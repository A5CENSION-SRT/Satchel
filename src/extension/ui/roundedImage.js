// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

// `part` is what is shown of the texture: left, top, right and bottom from 0 to
// 1. `size` and `radius` are in pixels of the screen.
const DECLARATIONS = `
uniform vec4 part;
uniform vec2 size;
uniform float radius;`;

// Fades out what is more than the radius away from the centre of a corner. The
// colours are multiplied by their opacity already, so all of them fade alike.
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

// To be called when no more images are drawn.
export function releaseShader() {
    template = null;
}

// Draws a loaded image with round corners, which styles can't do for the content
// of an actor. It fills the actor, and leaves out what is too wide or too high.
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
        // Otherwise a small icon would become a circle.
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
