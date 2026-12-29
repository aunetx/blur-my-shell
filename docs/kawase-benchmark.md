# Benchmarking dynamic Dual Kawase blur

See the [performance results](kawase-results.md) for measured CPU and GPU
costs, visual checks and the reasoning behind the defaults.

Run `make benchmark` from the repository root. The test needs the GNOME
Shell devkit, Python 3, PyGObject, GTK 4 and Pycairo. It starts a disposable
session with its own settings and two Wayland windows. Only **Kawase Lab**
has application blur enabled. The top bar and menus also use dynamic blur.

The benchmark and user installation default to asymmetric reconstruction
at 30 FPS with capture throttling, output caching, partial processing and
early detection of widespread damage. Explicit settings take precedence.
The scene starts with a moving stripe inside a 240 × 144 pixel region.

| Key | Action |
| --- | --- |
| 1 | Select the original v81 reconstruction. Turn off the cap with F for an uncapped comparison. |
| 2 | Select asymmetric reconstruction, skipping the half-resolution upsample. |
| 3 | Select single-pass reconstruction, blending the last two levels at output. |
| F | Toggle the 30 FPS blur cap without changing reconstruction. |
| B | Toggle capture throttling while the cap is active. |
| C | Toggle the output cache while the cap is active. |
| D | Toggle partial processing. |
| L | Switch between local motion and full-background animation. |
| M | Maximize or restore the test window. |
| Space | Pause at a fixed reference position or resume animation. |

All three modes retain the initial downsampling, dithering and mask. At one
level all modes coincide. At two levels the two alternative modes coincide.
Both skip sampling the original input at 100% intensity with more than one
level. Also compare below 100% intensity to isolate reconstruction quality.

## Test procedure

1. Keep the devkit visible and focus the test window. Press Super to leave
   the overview if necessary.
2. Pause with Space and switch between 1, 2 and 3. Inspect the circle edges,
   text, high-contrast blocks and gradient. Resume motion to check for flicker.
   Resize between runs as needed.
3. For partial processing, use local motion in mode 2 with the cap, capture
   throttling and caching enabled. Toggle D. Press L to check full-background
   updates and Space to check idle behavior. Look for stale edges or trails
   around the stripe.
4. To compare update rates, stay in mode 2 and toggle only F. To isolate
   capture and output caching at 30 FPS, press C, B, C, B in sequence.
   Allow 30 seconds per configuration, discard transitions and the first
   interval, then repeat in reverse order. To filter the log, start with
   `make benchmark 2>&1 | grep --line-buffered BMS-Kawase`.
5. Exit with Alt+F2, `debugexit`, Enter. The session removes its temporary
   settings. To try a user installation, sign in again and open the Kawase
   page in Blur my Shell preferences.

## Reading five-second intervals

### Work and damage

- Divide `updates` by `seconds` for the filter update rate. Counts can
  exceed 30 across multiple surfaces and views. `throttled` counts reuse
  due to the cap and `unchanged` counts reuse when no new pixels were copied.
  On a single view the cap requires a valid direct backdrop as the first
  effect. Geometry changes and clones may require extra updates.
- `deferredCaptures` counts postponed captures. Local changes request repaint
  of the region and the neighboring pixels required by the filter. Compare
  `copiedPx` to measure the area actually copied.
- `partialUpdates` requires a stable direct input on one view and a valid
  cache. Fractional scaling adds a margin for rounding and capture edges.
  A fragmented or insufficient repaint of that margin triggers a full repaint.
  Geometry changes, damage bounds covering at least 60% of the surface or
  expanded output covering at least 75% trigger full processing.
- `globalBypasses` counts cases that reach the 60% threshold before planning
  partial passes, including deferred captures. The damage bounds stop growing
  at this point. Copies still cover only pixels repainted by Mutter, even
  when there are gaps between regions.

### Multiple monitors

- `byView` groups paints, updates and cached outputs by logical view origin.
  Divide each view's `updates` by `seconds` to check its rate across surfaces.
- With the cap and cache enabled, a stable window spanning displays keeps
  one output per view. The composed backdrop and intermediate passes cover
  the visible region plus a margin for samples across the seam. Sampling
  stays aligned with the full surface. Captures remain available at the
  compositor's rate. Center the window over the seam, select full-background
  animation with L and toggle C without moving the window. Returning to one
  monitor restores partial processing for local damage.
- `clippedViews` counts updates that omit part of the surface. `compactViews`
  counts the subset using smaller textures. After 500 ms of stable geometry,
  views share a texture chain sized for the largest padded crop. An axis can
  shrink only if its pixel count divides evenly by two at each downsample.
  During movement or when neither axis can shrink, the filter uses
  `ClipNode` on full-size textures.
- Estimate the skipped fraction with `1 - intermediatePx / fullIntermediatePx`
  while the window is stationary across displays. The counters use actual
  reduced level sizes and estimate clipped areas before pixel rounding.
- Each stable view reuses its rectangle, output projection and pipeline
  uniforms. The shared input projection follows the active crop. Move the
  window without resizing, move it back and press M twice. Inspect the seam
  and corners on both displays. Repeat after changing scale.

### Cache and rendering counters

- `fastOutputs` counts cached outputs that skip filter preparation. This
  requires a deferred direct capture, valid output and unchanged geometry,
  scale, opacity, mask and effects.
- `cacheResizes` counts usable size changes without replacing the texture.
  Toggle M every 750 ms during animation. After two seconds at a smaller
  size, the next paint adjusts the allocation. Check `allocations` and
  `allocatedPx`.
- `cacheWrites` counts draws into an extra RGBA texture and `cachedOutputs`
  counts reuse. An 880 × 540 texture takes about 1.81 MiB. The compositor
  still draws it on each paint.
- `outputs` counts dynamic Dual Kawase draws. `largest` gives the largest
  input in pixels. Discard samples with no draws or mismatched sizes.
- `down`, `up`, `skippedUp` and `reused` count downsampling, intermediate
  upsampling, upsampling skipped relative to v81 and reuse. `sourceLayers`
  counts auxiliary input layers. Divide by `outputs` for per-draw values.
- Compare `intermediatePx` with `fullIntermediatePx` for filter passes and
  `cachePx` with `fullCachePx` for cache writes. `outputPx` sums composition
  area. These counters describe scheduled areas. Memory traffic can differ.
- `captures`, `blits` and `copiedPx` count capture attempts, copied rectangles
  and their area. `allocations` and `allocatedPx` cover main capture textures
  and dynamic blur targets allocated during the interval.
- `paintP95ms` is the 95th percentile of elapsed time between Shell's
  before-paint and after-paint signals per view. `viewPaints` counts views.
- The Shell line samples the entire devkit compositor in a separate
  five-second interval. CPU uses 100% per core. GPU render reports DRM
  render-engine milliseconds per second, or N/A when counters are missing.
  Other compositor work contributes to both values.

## Automated checks

Run `node scripts/test-kawase.mjs` to check radius transitions, damage
bounds, cache reuse and view geometry without starting GNOME Shell.

For fractional damage coverage on offset and odd-sized windows, point
`GI_TYPELIB_PATH` and `LD_LIBRARY_PATH` at Mutter. For example, with
Mutter 51 installed under `/usr/lib/mutter-51`, run

```sh
GI_TYPELIB_PATH=/usr/lib/mutter-51 LD_LIBRARY_PATH=/usr/lib/mutter-51 \
    gjs -m scripts/test-fractional-damage.js
```
