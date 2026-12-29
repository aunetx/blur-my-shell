# Dynamic Dual Kawase blur performance

The default path uses asymmetric reconstruction, limits blur updates to 30 FPS
per view, and caches the final output. It defers capture when the input can be
reused and processes only damaged regions when safe. Local motion produced the
largest reduction in GPU render time. For windows spanning two monitors,
smaller framebuffers reduced GPU work, while caching each view's configuration
reduced preparation time in all 16 paired comparisons.

## Reading the measurements

Each comparison used five-second intervals. Each experiment has its own
baseline and workload. **Do not add the percentages.** We did not measure
cumulative savings against v81 or power consumption.

CPU is GNOME Shell process usage, with 100% representing one core. GPU is
the compositor's DRM render-engine time in milliseconds per second. Lower
values are better for both. Tables show arithmetic means across intervals,
including the mean of the per-interval 95th percentiles for paint time.
Hardware and system load affect these numbers.

The [benchmark guide](kawase-benchmark.md) describes the scene and counters.
Temporary instrumented builds switched between implementations and timed
internal methods. The shipped benchmark exercises the final configuration.
It omits the temporary variants and timers.

## Single monitor

In the initial 880 × 540 test, the filter ran 297–299 times per interval
without a cap and 149–150 times with the cap during steady animation.
We chose asymmetric reconstruction after visually comparing all three modes.
We dropped adaptive resolution because the test did not establish a clear benefit.

### Damage tracking

We toggled partial processing with the cap and cache enabled. The local scene
animated a stripe inside a 240 × 144 pixel region. When the damage bounds
cover at least 60% of the surface, the filter skips partial pass planning.

| Scale and animation | Intervals per variant | CPU, full → partial (%) | GPU, full → partial (ms/s) |
| --- | ---: | ---: | ---: |
| 100% local | 6 | 17.05 → 14.32 | 68.26 → 19.92 |
| 100% full background | 6 | 10.96 → 10.49 | 86.76 → 83.15 |
| 125% local | 4 | 16.98 → 17.06 | 67.41 → 25.91 |
| 125% full background | 2 | 8.49 → 9.89 | 96.53 → 98.96 |
| 150% local | 4 | 15.78 → 16.18 | 89.57 → 29.84 |
| 150% full background | 2 | 8.89 → 9.09 | 116.97 → 108.63 |

GPU render time fell by about 62–71% with localized damage. Full-background
results varied, with only two intervals per variant at each fractional scale.
In a separate resize test, the output cache changed its usable size 20 times
without new allocations over five intervals after warm-up. Resizing still
updates immediately.

### Pipeline reuse and cached output

The 1280 × 768 local scene tested each change separately and together over
eight intervals per variant. The last column measures elapsed time spent
in the effect's paint code per second.

| Variant | CPU (%) | GPU (ms/s) | Effect paint time (ms/s) |
| --- | ---: | ---: | ---: |
| Baseline | 15.53 | 20.16 | 22.99 |
| Reuse pipelines | 14.73 | 20.06 | 18.95 |
| Fast path for valid cached output | 15.22 | 20.18 | 20.13 |
| Both | 14.26 | 19.99 | 16.14 |

Together these changes reduced effect paint time by about 30%. With the
whole background animated, the fast path reduced the mean cost per deferred
capture from 232 to 163 µs over eight intervals per variant.

## Window spanning two monitors

GNOME Shell 51.2 ran with two virtual 1920 × 1080 monitors at 60 Hz. The left
monitor stayed at 100%. An 880 × 540 logical window straddled the seam evenly.
The entire background on the right monitor was animated.

### Independent caches and framebuffer sizes

Enabling independent caches reduced total filter updates from about 90 to
60 per second, or about 30 per view. Across four intervals per variant and
scale, GPU time fell from 115.32 to 98.76 ms/s at 100%, from 166.61 to
139.30 at 125%, and from 171.71 to 141.96 at 150%.

A separate experiment kept both caches active and compared three ways of
filtering the shared backdrop. Each cell shows **CPU (%) / GPU (ms/s)**,
averaged over four intervals per variant and scale.

| Right monitor scale | Full surface | ClipNode | Smaller framebuffers |
| --- | ---: | ---: | ---: |
| 100% | 11.82 / 84.19 | 12.38 / 87.39 | 12.88 / 78.07 |
| 125% | 14.98 / 129.57 | 14.77 / 115.42 | 13.29 / 111.23 |
| 150% | 13.41 / 143.60 | 13.33 / 127.04 | 13.62 / 112.70 |

Including the sampling margin, the usable width fell from 880 to 512 pixels
at 100% and from 1760 to 1024 at mixed scales. This cut the usable area of
the composed input by 41.8% for this window position. Total memory also
includes captures and output caches. Mean GPU time improved at all three
scales. CPU usage rose slightly at two scales compared with clipping alone.
The filter retains clipping during the first 500 ms of stable geometry and
when neither axis can shrink without changing the sampling grid.

### Per-view output configuration

Both variants used smaller framebuffers. We compared the previous setup
with reuse of each view's rectangle, projection and output pipeline. We
repeated the 125% series in reverse order. Measurements exclude initialization
and transitions. Preparation time is elapsed time per `drawView()` call,
before Clutter executes the paint nodes.

| Right scale | Pairs | CPU (%) | GPU (ms/s) | Preparation (µs) | Paint P95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100% | 4 | 14.57 → 12.83 | 89.58 → 92.26 | 205 → 134 | 2.35 → 1.92 |
| 125% | 8 | 15.97 → 13.50 | 118.97 → 122.51 | 258 → 158 | 2.74 → 2.15 |
| 150% | 4 | 14.22 → 14.08 | 133.47 → 130.84 | 201 → 159 | 2.26 → 2.19 |

Preparation time fell by 34.7%, 38.5% and 20.9%, respectively. Process CPU
usage fell in 2 of 4, 7 of 8 and 2 of 4 pairs. GPU time improved in half the
pairs at each scale, so this phase showed no consistent GPU benefit.
Each monitor maintained about 30 updates per second. During steady intervals
there were no additional per-view pipeline copies, output projection changes
or texture allocations. The shared input projection still changes when
switching between different crops.

### Seam checks and remaining costs

Clipping matched full-surface rendering in six static and 48 animated
comparisons. We then compared smaller framebuffers against the full surface
in 12 static checks. All four comparisons at 100% on both monitors matched
pixel for pixel. At mixed scales the largest channel difference within
16 pixels on either side of the seam was 3 out of 255. Adding per-view
configuration caching matched the smaller-framebuffer output byte for byte
in all 14 comparisons, including off-center positions and restoration after
maximizing. These checks compared output textures on virtual displays.

Finally, over five intervals at 100% + 150%, constructing intermediate nodes
took 7.34 ms/s of elapsed time. All nodes together took 10.95 ms/s, including
the intermediate nodes. These timings exclude subsequent execution by
Clutter. We kept the current paint tree and did not benchmark a direct
rendering alternative.
