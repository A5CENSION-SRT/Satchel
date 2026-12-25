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
// How far the popup slides, away from the text cursor, while it appears.
const RISE = 8;
const CARD_WIDTH = 360;
const MIN_CARD_WIDTH = 240;
// How long the card stays when the selection moves on to a row without one. A
// row that has one again in that time finds it still there.
const CARD_DELAY = 200;

function getScale() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

// The content is laid out once, at the size it is going to have. Only the panel
// around it grows or shrinks, and cuts off what is outside.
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

// The popup as a window: its panel and the card beside it, where they go, the
// grab of keyboard and pointer, and the animations. It knows nothing about what
// they show.
export class Frame {
    constructor({settings, content, preview, onHidden, onResize}) {
        this._settings = settings;
        this._content = content;
        this._preview = preview;
        this._onHidden = onHidden;
        this._onResize = onResize;
        this._grab = null;
        // Whether the app has the keyboard for a moment, see lendKeyboard().
        this._isLent = false;
        this._anchor = null;
        // Where placePopup() put the panels, null until the first layout.
        this._place = null;
        // Where each panel is or is moving to.
        this._boxes = new Map();
        this._isCardLeaving = false;
        // A picture of the last page while it leaves, see turnPage().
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

    // Blur my Shell only follows a change of the setting for panels that ask to be
    // blurred, so ours say so instead of relying on being a menu.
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

    // To be followed by layOut() and open(), once the panels are filled. They are
    // measured correctly only when they are shown, as they have no style before.
    prepare(anchor) {
        if (!this.actor.visible)
            this.actor.opacity = 80;
        this.actor.show();
        this.card.hide();
        this._place = null;
        this._anchor = anchor;
        if (this._settings.get_string('popup-position') === 'pointer') {
            const [x, y] = global.get_pointer();
            this._anchor = {x, y, width: 1, height: 1};
        }
    }

    // Draws the panel so faintly that nobody sees it, and out of reach. At an
    // opacity of 0 it would not be drawn.
    drawUnseen() {
        this.actor.opacity = 1;
        Shell.util_set_hidden_from_pick(this.actor, true);
    }

    open() {
        Shell.util_set_hidden_from_pick(this.actor, false);
        // The words that an input method offers place themselves above the keyboard.
        Main.uiGroup.set_child_below_sibling(this.actor, Main.layoutManager.keyboardBox);
        this._takeGrab();
        if (this.actor.translation_y === 0 && this.actor.opacity < 255)
            this.actor.translation_y = this._rise;
        // If it was still closing, it turns around from where it is.
        this.actor.ease({opacity: 255, translation_y: 0, ...SOFTLY});
    }

    // The app gets the keyboard back at once, so that pasting does not wait for
    // the animation.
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

    // Gives the keyboard back to the app until the promise of the callback is
    // settled, with the popup still in sight. Returns whether it is still open.
    async lendKeyboard(callback) {
        this._isLent = true;
        this._releaseGrab();
        await callback();
        // Inserted text goes out with the events of the next update, to whatever has
        // the keyboard then.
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

    // Towards the text cursor, which can also be below the popup.
    get _rise() {
        const {y, height} = this._boxes.get(this.panel);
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

    // To be called before the contents change to another page, which then comes
    // from the right (1) or from the left (-1), while a picture of the last one
    // fades away.
    turnPage(direction) {
        // The page has been turned twice before it could be drawn.
        if (!this.isOpen || (this._lastPage && this._content.opacity === 0))
            return;

        this._endPageTurn();
        const clip = this._content.get_parent();
        const [x, y] = clip.get_transformed_position();
        const {width, height} = clip;
        const area = new Mtk.Rectangle({
            x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height),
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

    // Sizes the panel and chooses where it goes. While typing, only fitContent()
    // runs, so that the search box stays where it is. With `minWidth`, the
    // content may take the whole height and has no card.
    layOut(minWidth = 0) {
        const scale = getScale();
        const area = this._getWorkArea();
        const areaHeight = Math.floor(area.height / scale);
        const contentWidth = Math.max(minWidth, this._settings.get_int('popup-width') - PANEL_FRAME);
        const height = Math.min(this._settings.get_int('popup-height'), areaHeight);
        const maxHeight = (minWidth ? areaHeight : height) - PANEL_FRAME;
        // The scroll bar has its place in the padding on the right.
        this._content.style = `width: ${contentWidth + SCROLL_LANE}px; max-height: ${maxHeight}px;`;

        const width = (contentWidth + PANEL_FRAME) * scale;
        const hasCard = !minWidth && this._settings.get_boolean('show-preview');
        this._place = {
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
            width: this._place.cardWidth - around,
            height: this._place.maxHeight - around,
            lane: SCROLL_LANE * scale,
            // Concentric with the corner of the card around it.
            radius: Math.max(0,
                this.panel.get_theme_node().get_border_radius(St.Corner.TOPLEFT) - around / 2),
        });
        this.fitContent();
    }

    // To be called when the height of the content may have changed.
    fitContent() {
        if (!this._place)
            return;
        const {area, x, y, width} = this._place;
        const height = this._getPanelHeight();
        this._move(this.panel, {
            x, width, height, y: Math.min(y, area.y + area.height - height),
        });
    }

    // Whether the preview is turned on and there is room for it.
    get hasCard() {
        return this._place?.cardWidth > 0;
    }

    // Shows the card at the size of its content, level with the given place.
    showCard(y) {
        // It has to be shown to be measured, as it has no style before.
        const isNew = !this.card.visible;
        if (isNew) {
            this._boxes.delete(this.card);
            this.card.opacity = 0;
            this.card.show();
        }

        const {area, x, width, onLeft, maxHeight} = this._place;
        const border = 2 * getScale();
        const gap = PANEL_GAP * getScale();
        const content = this._preview.actor;
        content.set_width(-1);
        const contentWidth = Math.min(this._place.cardWidth - border,
            Math.ceil(content.get_preferred_width(-1)[1]) + this._preview.spareWidth);
        content.set_width(contentWidth);
        const cardWidth = contentWidth + border;
        const height = Math.min(maxHeight,
            Math.ceil(content.get_preferred_height(contentWidth)[1]) + border);
        // It stays within the height of the popup where it can.
        const {y: panelY, height: panelHeight} = this._boxes.get(this.panel);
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

    // Takes the card away. While the selection moves in the list, it waits a short
    // time, not to flicker when that runs over rows with and without one.
    hideCard(waits) {
        if (this.card.visible && !this._isCardLeaving) {
            this._isCardLeaving = true;
            this.card.ease({
                opacity: 0,
                delay: waits ? CARD_DELAY : 0,
                ...SOFTLY,
                onComplete: () => this.card.hide(),
            });
        }
    }

    _move(actor, box) {
        const old = this._boxes.get(actor);
        this._boxes.set(actor, box);
        if (this.isOpen && actor.visible && old) {
            // Moving to where it is going already would start all over again.
            if (Object.keys(box).some(key => box[key] !== old[key]))
                actor.ease({...box, ...moving(SOFTLY)});
            return;
        }
        for (const property of Object.keys(box))
            actor.remove_transition(property);
        actor.set(box);
    }

    // The height the panel needs around its content, with the border.
    _getPanelHeight() {
        return this._content.get_preferred_height(-1)[1] + 2 * getScale();
    }

    // The layer that keeps text readable on blurred glass has to contrast with
    // the text, whose colour is up to the theme.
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

    // A wheel sends whole steps, a touchpad small parts of them. Steps come a
    // second time as an event with a direction, which is left out.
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
