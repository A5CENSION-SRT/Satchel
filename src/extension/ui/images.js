// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

// The most room there is for an image in the preview, in CSS pixels.
const MAX_WIDTH = 340;
const MAX_HEIGHT = 430;
const MAX_IMAGES = 24;
// Decoding a large image keeps a processor core busy.
const MAX_LOADS = 3;
// Images that can't be read are never reported, so their place is given away.
const LOAD_TIMEOUT = 2000 * 1000;

// Loads images once, at the size of the preview, for both the list and the
// preview, and keeps those used last. St.TextureCache decodes them off the main
// thread; GdkPixbuf's own asynchronous functions do not.
export class ImageCache {
    constructor({store}) {
        this._store = store;
        this._images = new Map();
        // Image loads that wait, the most wanted last, and the running ones.
        this._waiting = [];
        this._running = [];
    }

    // Returns the image as content for an actor, or undefined when it is not
    // loaded.
    get(clip) {
        const image = this._images.get(clip.id);
        if (image) {
            this._images.delete(clip.id);
            this._images.set(clip.id, image);
        }
        return image;
    }

    // Loads images in the reverse order of the calls, as the last one is what
    // the user looks at. `onLoaded` is not called for an unreadable image, or
    // when clear() comes first.
    load(clip, onLoaded) {
        const image = this.get(clip);
        const load = [...this._waiting, ...this._running].find(({id}) => id === clip.id);
        if (image) {
            onLoaded(image);
        } else if (load) {
            load.callbacks.push(onLoaded);
            if (this._waiting.includes(load)) {
                this._waiting.splice(this._waiting.indexOf(load), 1);
                this._waiting.push(load);
            }
        } else {
            const path = this._store.blobPath(clip.id, 'image/');
            if (!path)
                return;
            const size = fitImage(clip, MAX_WIDTH, MAX_HEIGHT);
            this._waiting.push({id: clip.id, path, size, callbacks: [onLoaded]});
        }
        this._startLoads();
    }

    clear() {
        this._waiting = [];
        this._running = [];
        this._images.clear();
    }

    _startLoads() {
        const now = GLib.get_monotonic_time();
        this._running = this._running.filter(({start}) => now - start < LOAD_TIMEOUT);
        while (this._running.length < MAX_LOADS && this._waiting.length > 0) {
            const load = this._waiting.pop();
            this._running.push(load);
            const {scale_factor: scale} = St.ThemeContext.get_for_stage(global.stage);
            const [width, height] = load.size;
            load.start = now;
            load.actor = St.TextureCache.get_default().load_file_async(
                Gio.File.new_for_path(load.path), width * scale, height * scale,
                scale, global.stage.get_resource_scale());
            load.actor.connect('notify::content', ({content}) => this._finish(load, content));
        }
    }

    _finish(load, content) {
        // It may have been given up in the meantime.
        if (!this._running.includes(load))
            return;
        this._running.splice(this._running.indexOf(load), 1);
        this._images.set(load.id, content);
        if (this._images.size > MAX_IMAGES)
            this._images.delete(this._images.keys().next().value);
        load.callbacks.forEach(callback => callback(content));
        this._startLoads();
    }
}

// The size at which an image fits into the given room, never larger than it is.
// When its size is not known, the room is taken as it is.
export function fitImage({width, height}, maxWidth, maxHeight) {
    if (!width || !height)
        return [maxWidth, maxHeight];
    const scale = Math.min(1, maxWidth / width, maxHeight / height);
    return [width, height].map(side => Math.max(1, Math.round(side * scale)));
}
