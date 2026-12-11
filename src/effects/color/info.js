import { ColorEffect } from './color.js';
import { AdaptiveBrightnessEffect } from './adaptive_brightness.js';
import { LuminosityEffect } from './luminosity.js';
import { RgbToHslEffect } from './rgb_to_hsl.js';
import { HslToRgbEffect } from './hsl_to_rgb.js';

export function get_color_effects(_) {
    return {
        color: {
            class: ColorEffect,
            name: _("Color"),
            description: _("An effect that blends a color into the pipeline."),
            // TODO make this RGB + blend
            editable_params: {
                color: {
                    name: _("Color"),
                    description: _("The color to blend in. The blending amount is controlled by the opacity of the color."),
                    type: "rgba",
                    use_alpha: true
                },
                blend_mode: {
                    name: _("Blend mode"),
                    description: _("How the color is blended in."),
                    type: "dropdown",
                    options: [
                        _("Normal"),
                        _("Multiply"),
                        _("Screen"),
                        _("Overlay"),
                        _("Darken"),
                        _("Lighten"),
                        _("Plus darker"),
                        _("Plus lighter"),
                        _("Color dodge"),
                        _("Color burn"),
                        _("Hard light"),
                        _("Soft light"),
                        _("Difference"),
                        _("Exclusion"),
                        _("Hue"),
                        _("Saturation"),
                        _("Color"),
                        _("Luminosity")
                    ]
                }
            }
        },
        adaptive_brightness: {
            class: AdaptiveBrightnessEffect,
            name: _("Adaptive brightness"),
            description: _("Keeps the surface's average brightness inside an acceptable range, so blurred text stays readable on both dark and light backdrops."),
            editable_params: {
                auto: {
                    name: _("Automatic"),
                    description: _("Choose the mode from the surface size. Turn off to pick one manually."),
                    type: "boolean"
                },
                mode: {
                    name: _("Mode"),
                    description: _("Used when automatic mode is off."),
                    type: "dropdown",
                    options: [
                        _("Whole surface"),
                        _("Per pixel")
                    ]
                },
                min_brightness: {
                    name: _("Minimum brightness"),
                    description: _("The darkest the surface average is allowed to be."),
                    type: "float",
                    min: 0.,
                    max: 1.,
                    increment: 0.01,
                    big_increment: 0.1,
                    digits: 2
                },
                max_brightness: {
                    name: _("Maximum brightness"),
                    description: _("The brightest the surface average is allowed to be."),
                    type: "float",
                    min: 0.,
                    max: 1.,
                    increment: 0.01,
                    big_increment: 0.1,
                    digits: 2
                },
            }
        },
        luminosity: {
            class: LuminosityEffect,
            name: _("Luminosity"),
            description: _("An effect that affects the luminosity of the image."),
            editable_params: {
                brightness_shift: {
                    name: _("Shift brightness"),
                    description: _("The brightness to add or remove from the image."),
                    type: "float",
                    min: -1.,
                    max: 1.,
                    increment: 0.01,
                    big_increment: 0.1,
                    digits: 2
                },
                brightness_multiplicator: {
                    name: _("Brightness multiplier"),
                    description: _("Multiplies image brightness; 0 is black and 1 leaves brightness unchanged."),
                    type: "float",
                    min: 0.,
                    max: 2.,
                    increment: 0.01,
                    big_increment: 0.1,
                    digits: 2
                },
                contrast: {
                    name: _("Contrast"),
                    description: _("Adjusts image contrast around the selected contrast center."),
                    type: "float",
                    min: 0.,
                    max: 2.,
                    increment: 0.01,
                    big_increment: 0.1,
                    digits: 2
                },
                contrast_center: {
                    name: _("Contrast center"),
                    description: _("The center of the contrast to use."),
                    type: "float",
                    min: 0.,
                    max: 1.,
                    increment: 0.01,
                    big_increment: 0.1,
                    digits: 2
                },
                saturation_multiplicator: {
                    name: _("Saturation"),
                    description: _("Multiplies image saturation; 0 removes all color and 1 leaves saturation unchanged."),
                    type: "float",
                    min: 0.,
                    max: 2.,
                    increment: 0.01,
                    big_increment: 0.1,
                    digits: 2
                },
            }
        },
        rgb_to_hsl: {
            class: RgbToHslEffect,
            name: _("RGB to HSL (advanced effect)"),
            description: _("Converts the image from RGBA color space to HSLA."),
            editable_params: {}
        },
        hsl_to_rgb: {
            class: HslToRgbEffect,
            name: _("HSL to RGB (advanced effect)"),
            description: _("Converts the image from HSLA color space to RGBA."),
            editable_params: {}
        },
    };
}
