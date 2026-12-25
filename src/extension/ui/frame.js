// SPDX-License-Identifier: GPL-3.0-or-later

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {getIBusManager} from 'resource:///org/gnome/shell/misc/ibusManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {PAGE_TURN, SOFTLY, moving, sliding} from '../platform/motion.js';
import {placePopup} from './placement.js';

// From stylesheet.css: padding and border on both sides of a panel.
export const PANEL_FRAME = 18;
const SCROLL_LANE = 8;
const PANEL_GAP = 8;
const PAGE_SHIFT = 24;
const RISE = 8;
const CARD_WIDTH = 360;
const MIN_CARD_WIDTH = 240;
// Keeps the card through a row without one, so that it does not flicker.
const CARD_DELAY = 200;

function getScale() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

// The content keeps its final size; the panel around it grows and cuts it off.
function createPanel(content) {
    const clip = new St.Widget({
        layout_manager: new Clutter.FixedLayout(),
        clip_to_allocation: true,
        x_expand: true,
        y_expand: true,
    });
    clip.add_child(content);
    const panel = new St.Widget({
        style_class: 'popup-menu-content satchel-panel',
        layout_manager: new Clutter.BinLayout(),
        reactive: true,
    });
    panel.add_child(clip);
    return panel;
}

// The popup as a window: where its panel and card go, the grab, and the animations.
export class Frame {
    constructor({settings, content, preview, onHidden, onResize}) {
        this._settings = settings;
        this._content = content;
        this._preview = preview;
        this._onHidden = onHidden;
        this._onResize = onResize;
        this._grab = null;
        this._isLent = false;
        this._anchor = null;
        // Where placePopup() put the panels, null until the first layout.
        this._placement = null;
        this._targetBoxes = new Map();
        this._isCardLeaving = false;
        this._lastPage = null;
        this._scrolled = 0;
        this._styleClass = '';

        this.actor = new St.Widget({
            style_class: 'popup-menu',
            layout_manager: new Clutter.FixedLayout(),
            // To see the events of the panels first.
            reactive: true,
            visible: false,
            accessible_role: Atk.Role.DIALOG,
            accessible_name: 'Satchel',
        });
        this.actor.connect('captured-event', (_actor, event) => this._onCapturedEvent(event));

        this.panel = createPanel(content);
        this.panel.connect('style-changed', () => this._syncGlass());
        this.card = createPanel(preview.actor);
        this.card.hide();
        this.actor.add_child(this.card);
        this.actor.add_child(this.panel);

        Main.uiGroup.add_child(this.actor);
        Main.layoutManager.connectObject('monitors-changed', () => this.close(), this);
    }

    destroy() {
        this.close();
        Main.layoutManager.disconnectObject(this);
        this.actor.destroy();
    }

    // Blur my Shell follows the blur setting only for panels that ask for it, so ours do.
    applySettings() {
        const blur = this._settings.get_boolean('popup-blur');
        for (const panel of [this.panel, this.card]) {
            if (blur)
                panel.add_style_class_name('bms-popup-blur-target');
            else
                panel.remove_style_class_name('bms-popup-blur-target');
        }
        const style = this._settings.get_string('popup-style');
        this._styleClass = [
            'popup-menu',
            style === 'system' ? '' : `satchel-${style}`,
            this._settings.get_string('popup-density') === 'compact' ? 'satchel-compact' : '',
            blur ? '' : 'bms-popup-blur-skip',
        ].join(' ');
        this.actor.style_class = this._styleClass;
        this._syncGlass();
    }

    get isOpen() {
        return this._grab !== null || this._isLent;
    }

    // Call layOut() and open() after this. Panels have no style until shown.
    prepare(anchor) {
        if (!this.actor.visible)
            this.actor.opacity = 80;
        this.actor.show();
        this.card.hide();
        this._placement = null;
        this._anchor = anchor;
        if (this._settings.get_string('popup-position') === 'pointer') {
            const [x, y] = global.get_pointer();
            this._anchor = {x, y, width: 1, height: 1};
        }
    }

    // At an opacity of 0 it would not be drawn at all.
    drawUnseen() {
        this.actor.opacity = 1;
        Shell.util_set_hidden_from_pick(this.actor, true);
    }

    open() {
        Shell.util_set_hidden_from_pick(this.actor, false);
        Main.uiGroup.set_child_below_sibling(this.actor, Main.layoutManager.keyboardBox);
        this._takeGrab();
        if (this.actor.translation_y === 0 && this.actor.opacity < 255)
            this.actor.translation_y = this._rise;
        // One that is still closing turns around from where it is.
        this.actor.ease({opacity: 255, translation_y: 0, ...SOFTLY});
    }

    // Gives the keyboard back at once, so that pasting does not wait for the animation.
    close() {
        if (!this.isOpen)
            return;

        this._isLent = false;
        this._releaseGrab();
        Shell.util_set_hidden_from_pick(this.actor, true);
        this.actor.ease({
            opacity: 0,
            translation_y: this._rise,
            ...SOFTLY,
            onComplete: () => this.hide(),
        });
    }

    // Lends the keyboard to the app until the callback settles, with the popup in
    // sight. Returns whether it is still open.
    async lendKeyboard(callback) {
        this._isLent = true;
        this._releaseGrab();
        await callback();
        // Inserted text goes to whoever has the keyboard at the next update.
        await new Promise(resolve => {
            const id = global.stage.connect('after-update', () => {
                global.stage.disconnect(id);
                resolve();
            });
            global.stage.schedule_update();
        });
        if (!this._isLent)
            return false;
        this._isLent = false;
        this._takeGrab();
        return true;
    }

    get _rise() {
        const {y, height} = this._targetBoxes.get(this.panel);
        return sliding(y + height <= this._anchor.y ? RISE : -RISE);
    }

    _takeGrab() {
        this._grab ??= Main.pushModal(this.actor, {actionMode: Shell.ActionMode.POPUP});
    }

    _releaseGrab() {
        if (this._grab)
            Main.popModal(this._grab);
        this._grab = null;
    }

    // Call before the contents change. The new page comes from the right (1) or
    // from the left (-1), and a picture of the last one fades away.
    turnPage(direction) {
        // Ignores a turn made before the last one was drawn.
        if (!this.isOpen || (this._lastPage && this._content.opacity === 0))
            return;

        this._endPageTurn();
        const clip = this._content.get_parent();
        const [x, y] = clip.get_transformed_position();
        const {width, height} = clip;
        const area = new Mtk.Rectangle({
            x: Math.round(x),
            y: Math.round(y),
            width: Math.round(width),
            height: Math.round(height),
        });
        const [, , , scale] = global.stage.get_capture_final_size(area);
        const page = new Clutter.Actor({
            content: global.stage.paint_to_content(area, scale, null, Clutter.PaintFlag.NO_CURSORS),
            width: area.width,
            height: area.height,
        });
        this._lastPage = page;
        clip.add_child(page);
        this._content.set({opacity: 0, translation_x: direction * sliding(PAGE_SHIFT)});
        this._content.ease({opacity: 255, translation_x: 0, ...PAGE_TURN});
        page.ease({
            opacity: 0,
            ...PAGE_TURN,
            onComplete: () => this._endPageTurn(),
        });
    }

    _endPageTurn() {
        this._lastPage?.destroy();
        this._lastPage = null;
        this._content.remove_transition('opacity');
        this._content.remove_transition('translation-x');
        this._content.set({opacity: 255, translation_x: 0});
    }

    hide() {
        this._endPageTurn();
        this.actor.hide();
        this.actor.translation_y = 0;
        this._onHidden();
    }

    // Sizes the panel and places it. While typing, only fitContent() runs, so that the
    // search box stays put. With `minWidth`, the content has no card.
    layOut(minWidth = 0) {
        const scale = getScale();
        const area = this._getWorkArea();
        const areaHeight = Math.floor(area.height / scale);
        const contentWidth = Math.max(minWidth,
            this._settings.get_int('popup-width') - PANEL_FRAME);
        const height = Math.min(this._settings.get_int('popup-height'), areaHeight);
        const maxHeight = (minWidth ? areaHeight : height) - PANEL_FRAME;
        this._content.style = `width: ${contentWidth + SCROLL_LANE}px; max-height: ${maxHeight}px;`;

        const width = (contentWidth + PANEL_FRAME) * scale;
        const hasCard = !minWidth && this._settings.get_boolean('show-preview');
        this._placement = {
            area,
            width,
            maxHeight: height * scale,
            ...placePopup({
                anchor: this._anchor,
                area,
                width,
                height: this._getPanelHeight(),
                centred: this._settings.get_string('popup-position') === 'center',
                card: hasCard ? {
                    width: CARD_WIDTH * scale,
                    minWidth: MIN_CARD_WIDTH * scale,
                    gap: PANEL_GAP * scale,
                } : null,
            }),
        };
        const around = PANEL_FRAME * scale;
        this._preview.setLimits({
            width: this._placement.cardWidth - around,
            height: this._placement.maxHeight - around,
            lane: SCROLL_LANE * scale,
            radius: Math.max(0,
                this.panel.get_theme_node().get_border_radius(St.Corner.TOPLEFT) - around / 2),
        });
        this.fitContent();
    }

    // Call when the height of the content may have changed.
    fitContent() {
        if (!this._placement)
            return;
        const {area, x, y, width} = this._placement;
        const height = this._getPanelHeight();
        this._move(this.panel, {
            x, width, height, y: Math.min(y, area.y + area.height - height),
        });
    }

    get hasCard() {
        return this._placement?.cardWidth > 0;
    }

    // Shows the card at the size of its content, level with the given place.
    showCard(y) {
        const isNew = !this.card.visible;
        if (isNew) {
            this._targetBoxes.delete(this.card);
            this.card.opacity = 0;
            this.card.show();
        }

        const {area, x, width, onLeft, maxHeight} = this._placement;
        const border = 2 * getScale();
        const gap = PANEL_GAP * getScale();
        const content = this._preview.actor;
        content.set_width(-1);
        const contentWidth = Math.min(this._placement.cardWidth - border,
            Math.ceil(content.get_preferred_width(-1)[1]) + this._preview.spareWidth);
        content.set_width(contentWidth);
        const cardWidth = contentWidth + border;
        const height = Math.min(maxHeight,
            Math.ceil(content.get_preferred_height(contentWidth)[1]) + border);
        const {y: panelY, height: panelHeight} = this._targetBoxes.get(this.panel);
        const lowest = Math.max(panelY, panelY + panelHeight - height);
        const level = Math.max(panelY, Math.min(y - height / 2, lowest));
        const top = Math.max(area.y, Math.min(level, area.y + area.height - height));
        this._move(this.card, {
            x: onLeft ? x - gap - cardWidth : x + width + gap,
            y: Math.round(top),
            width: cardWidth,
            height,
        });

        if (isNew || this._isCardLeaving)
            this.card.ease({opacity: 255, ...SOFTLY});
        this._isCardLeaving = false;
    }

    // Without `shouldWait`, the card leaves at once.
    hideCard(shouldWait) {
        if (this.card.visible && !this._isCardLeaving) {
            this._isCardLeaving = true;
            this.card.ease({
                opacity: 0,
                delay: shouldWait ? CARD_DELAY : 0,
                ...SOFTLY,
                onComplete: () => this.card.hide(),
            });
        }
    }

    _move(actor, box) {
        const old = this._targetBoxes.get(actor);
        this._targetBoxes.set(actor, box);
        if (this.isOpen && actor.visible && old) {
            // Moving to the same place again would restart the animation.
            if (Object.keys(box).some(key => box[key] !== old[key]))
                actor.ease({...box, ...moving(SOFTLY)});
            return;
        }
        for (const property of Object.keys(box))
            actor.remove_transition(property);
        actor.set(box);
    }

    _getPanelHeight() {
        const [, width] = this._content.get_preferred_width(-1);
        return this._content.get_preferred_height(width)[1] + 2 * getScale();
    }

    // The glass layer contrasts with the text colour, which the theme chooses.
    _syncGlass() {
        const {red, green, blue} = this.panel.get_theme_node().get_foreground_color();
        const glass = red + green + blue > 3 * 128 ? 'satchel-dark-glass' : 'satchel-light-glass';
        this.actor.style_class = `${this._styleClass} ${glass}`;
    }

    _getWorkArea() {
        const {x, y, width, height} = this._anchor;
        const monitor = global.display.get_monitor_index_for_rect(new Mtk.Rectangle({
            x: Math.round(x),
            y: Math.round(y),
            width: Math.max(1, Math.round(width)),
            height: Math.max(1, Math.round(height)),
        }));
        return Main.layoutManager.getWorkAreaForMonitor(
            monitor < 0 ? Main.layoutManager.primaryIndex : monitor);
    }

    _onCapturedEvent(event) {
        // The keys of the on-screen keyboard are outside of our grab.
        if (Main.keyboard.maybeHandleEvent(event))
            return Clutter.EVENT_STOP;

        const type = event.type();
        if (type === Clutter.EventType.SCROLL &&
            (event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0) {
            this._onControlScroll(event);
            return Clutter.EVENT_STOP;
        }

        const target = global.stage.get_event_actor(event);
        // The words can't be clicked during our grab, but are chosen with keys.
        if (getIBusManager()._candidatePopup?.contains(target))
            return Clutter.EVENT_STOP;
        const isPress = type === Clutter.EventType.BUTTON_PRESS ||
            type === Clutter.EventType.TOUCH_BEGIN;
        if (isPress && (target === this.actor || !this.actor.contains(target))) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // A wheel step comes twice, the second time as an event with a direction.
    _onControlScroll(event) {
        if (event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH)
            return;
        this._scrolled += event.get_scroll_delta()[1];
        const steps = Math.trunc(this._scrolled);
        this._scrolled -= steps;
        if (steps !== 0)
            this._onResize(-steps);
    }
}
