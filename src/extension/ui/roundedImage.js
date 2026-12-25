// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

// `part` is the visible area of the texture from 0 to 1. The rest is in screen pixels.
const DECLARATIONS = `
uniform vec4 part;
uniform vec2 size;
uniform float radius;`;

// Fades what lies outside the corners. Colours are premultiplied by their opacity.
const CODE = `
vec2 place = (cogl_tex_coord_in[0].xy - part.xy) / (part.zw - part.xy) * size;
vec2 beyond = max(abs(place - size / 2.0) - (size / 2.0 - radius), 0.0);
cogl_color_out *= clamp(radius + 0.5 - length(beyond), 0.0, 1.0);`;

// Made once, as every copy uses the same compiled shader.
let template = null;

function createPipeline(texture) {
    if (!template) {
        template = Cogl.Pipeline.new(global.stage.context.get_backend().get_cogl_context());
        template.add_snippet(Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE));
    }
    const pipeline = template.copy();
    pipeline.set_layer_texture(0, texture);
    pipeline.set_layer_filters(0,
        Cogl.PipelineFilter.LINEAR_MIPMAP_LINEAR, Cogl.PipelineFilter.LINEAR);
    return pipeline;
}

// Call when no more images are drawn.
export function releaseShader() {
    template = null;
}

// Fills an actor with an image with round corners, which styles cannot do.
export const RoundedImage = GObject.registerClass({
    Implements: [Clutter.Content],
}, class SatchelRoundedImage extends GObject.Object {
    constructor(image, radius) {
        super();
        this._texture = image.get_texture();
        this._pipeline = createPipeline(this._texture);
        this._radius = radius;
    }

    vfunc_get_preferred_size() {
        return [true, this._texture.get_width(), this._texture.get_height()];
    }

    vfunc_paint_content(actor, node, _paintContext) {
        const box = actor.get_content_box();
        const [width, height] = [box.get_width(), box.get_height()];
        const zoom = Math.max(
            width / this._texture.get_width(), height / this._texture.get_height());
        const x = (1 - width / (this._texture.get_width() * zoom)) / 2;
        const y = (1 - height / (this._texture.get_height() * zoom)) / 2;
        const part = [x, y, 1 - x, 1 - y];

        const scale = actor.get_resource_scale();
        const opacity = actor.get_paint_opacity() / 255;
        const color = new Cogl.Color();
        color.init_from_4f(opacity, opacity, opacity, opacity);
        this._pipeline.set_color(color);
        this._setUniform('part', part);
        this._setUniform('size', [width * scale, height * scale]);
        const radius = Math.min(this._radius, Math.min(width, height) / 4);
        this._setUniform('radius', [radius * scale]);

        const image = new Clutter.PipelineNode(this._pipeline);
        image.add_texture_rectangle(box, ...part);
        node.add_child(image);
    }

    _setUniform(name, values) {
        this._pipeline.set_uniform_float(
            this._pipeline.get_uniform_location(name), values.length, 1, values);
    }
});
