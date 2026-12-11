uniform sampler2D tex;
uniform float min_brightness;
uniform float max_brightness;
uniform float opacity_factor;

float bms_adaptive_luminance(vec3 color) {
    return dot(color, vec3(0.2126, 0.7152, 0.0722));
}

vec4 bms_adaptive_brightness(vec4 c, float min_b, float max_b, float amount) {
    if (c.a <= 0.0)
        return c;

    vec3 pix_color = c.rgb / c.a;
    float luminance = bms_adaptive_luminance(pix_color);
    float low = min(min_b, max_b);
    float high = max(min_b, max_b);
    float target = clamp(luminance, low, high);
    vec3 adjusted = luminance > 1.0e-5
        ? clamp(pix_color * (target / luminance), 0.0, 1.0)
        : vec3(target);
    return vec4(mix(pix_color, adjusted, amount) * c.a, c.a);
}

void main() {
    cogl_color_out = bms_adaptive_brightness(bms_texture2D(tex, cogl_tex_coord_in[0].st),
        min_brightness, max_brightness, opacity_factor);
}
