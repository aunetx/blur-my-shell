uniform sampler2D tex;
uniform sampler2D brightness_tex;
uniform float min_brightness;
uniform float max_brightness;
uniform float opacity_factor;

void main() {
    vec4 c = bms_texture2D(tex, cogl_tex_coord_in[0].st);
    if (c.a <= 0.0) {
        cogl_color_out = c;
        return;
    }

    vec3 pix_color = c.rgb / c.a;
    float brightness = texture2D(brightness_tex, vec2(0.5)).r;
    float low = min(min_brightness, max_brightness);
    float high = max(min_brightness, max_brightness);
    float target = clamp(brightness, low, high);
    float gain = brightness > 1.0e-5 ? target / brightness : 1.0;
    vec3 adjusted = clamp(pix_color * gain, 0.0, 1.0);

    cogl_color_out = vec4(mix(pix_color, adjusted, opacity_factor) * c.a, c.a);
}