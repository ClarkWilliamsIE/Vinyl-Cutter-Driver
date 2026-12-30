# Fill shapes with fields that cannot crease

The gaps in the middle of shapes and the swarms of tiny specks come from the maths itself, so tuning will not remove them. Contouring a distance field means drawing level sets of a solution to the eikonal equation. That field creases along the medial axis and has a small local maximum at every corner, spur and noise bump, and each maximum spawns a family of shrinking closed loops. Raising the minimum length deletes some loops but never stops them forming. Three branches of maths are almost absent from plotter tools, and each fixes the problem by construction. **Elliptic PDEs** (harmonic and conductivity equations) obey a maximum principle, so their level sets cannot form free-floating islands and they close cleanly onto the skeleton. **Phase or stripe fields** (Knöppel–Crane stripe patterns, Swift–Hohenberg) keep line spacing constant right to the centre by inserting branch points where an offset fill would leave a hole. **Measure-matching trajectories** (HEDAC ergodic coverage, kernel optimal transport) steer one continuous pen stroke toward whatever "ink debt" remains. The recommended first build is a **harmonic-eikonal fill**: one fast-sweeping pass and one Poisson solve, with tone setting the PDE coefficients. Build a **stripe-phase fill** next and a **HEDAC single-stroke "ink-debt pen"** third. Searches found no plotter or line-art use of any of the three, though the underlying maths is all published. The novelty checks were limited, and CAM "harmonic toolpaths" and ergodic robot drawing should be checked before anyone claims a first.

## Distance-field contours crease at the centre by necessity

Any contour fill draws level sets ψ = kΔ of some scalar field ψ, and the local gap between neighbouring lines is Δ/|∇ψ|. A ballpoint lays down ink roughly in proportion to the length of line drawn. So the natural target is line spacing s(x) = w/τ(x), where w ≈ 0.5 mm is the pen width and τ ∈ [0,1] is darkness. Asking for that spacing everywhere gives |∇ψ| = 1/s(x), which is the **eikonal equation**. Its viscosity solution, the (tone-weighted) distance from the outline, is the "correct" density field, and the app's current fill is its unweighted special case. Eikonal solutions are only Lipschitz, though. Fronts moving in from opposite sides meet along the medial axis and form a crease. The innermost loop then stops anywhere from zero to one full spacing short of that crease. The result is either a slim lens-shaped hole along the centre or crowded lines there, which matches the "gap in the middle" complaint. The same field has a small local maximum wherever a corner, a medial-axis spur or the noise option creates a bump. Each maximum produces nested closed loops that shrink to zero size. Those loops are the specks, and a minimum-length filter can only delete them, leaving holes, or keep them.

Smooth PDEs remove the crease but break the density. Heat-flow, Poisson and Laplace solutions are infinitely smooth inside the shape. The heat method, for example, recovers distance in three steps: a heat solve (id − tΔ)u = u₀, a normalised gradient X = −∇u/|∇u|, and a Poisson solve Δφ = ∇·X. Its authors include a "smoothed distance" mode in which a larger t rounds off creases ([Geodesics in Heat](https://ar5iv.arxiv.org/html/1204.6216)). That makes a cheap drop-in improvement to the current offsets, but it is still a contour method with a centre seam. The useful lever comes from potential theory. **A harmonic (or conductivity-equation) function has no interior maxima or minima.** If u is harmonic in a region and constant on some closed curve inside it, u is constant everywhere that curve encloses. So no level curve can close around a patch of interior on its own, and any closed level loop must enclose part of the boundary data. Specks are then impossible unless the boundary data asks for them. The first-ranked method below uses this argument directly. The second family (stripes) gets the same effect through an energy that penalises small closed stripes. The third family (ergodic coverage) sidesteps contours entirely.

A second diagnosis from dynamics backs this up. Any method that propagates inward from the boundary tends to leave a hollow core. A billiard ball in a circular table, for instance, stays tangent to a caustic circle of radius R·sin θ and never enters it. This is standard billiard theory, not checked against a source in this research. Methods driven by a remaining-deficit potential do not share that failure, because the potential peaks wherever ink is still missing, centre included.

## Plotter practice recycles six primitives and leaves whole fields untouched

Almost every plotter or non-photorealistic method falls into one of six families:

- point sets plus routing (stippling with TSP or Delaunay)
- curves following a direction field (hatching, streamlines, flow fields)
- level sets of a scalar field (offsets, spirals)
- curve evolution with particle forces (mazes, differential growth)
- tile grammars (Truchet tiles, space-filling curves)
- modulated carriers (squiggles, circular scribbles)

DrawingBot V3, the most complete open toolbox, ships sketch, streamline, spiral, hatch, Voronoi, TSP, circular-scribble, grid-halftone and mosaic modules ([DBV3 docs](https://docs.drawingbotv3.com/en/latest/pfms.html)). plotterfun adds squiggle, spiral, sawtooth, springs, Truchet, waves and stipple-with-2-opt ([plotterfun](https://github.com/graza/plotterfun)). Several heavier ideas are also already published:

- **Optimal transport** is used for stippling point placement through power diagrams ([de Goes et al. 2012](https://www.geometry.caltech.edu/BlueNoise/)).
- **Lennard-Jones curve evolution** for labyrinths ([Pedersen & Singh](https://dgp.toronto.edu/~karan/pdf/mazes.pdf)) is covered by US patents ([US7928983](https://patents.google.com/patent/US7928983)). Differential growth is a staple of generative art ([Webb](https://medium.com/@jason.webb/exploring-2d-differential-growth-with-javascript-1843fd51b0ce)).
- **Geodesic wavefronts** already appear in plotter software. SLStudio's Contour tool uses fast marching from chosen origins, plus Jobard–Lefer streamlines and slicer-style concentric infill. It does not mention curvature flow ([SLStudio](https://buttondown.com/SLStudio.nz/archive/mesmerising-contour-tool/)).
- **Gray–Scott reaction–diffusion** is common as browser pattern art ([reaction-diffusion-webgl](https://www.github.com/piellardj/reaction-diffusion-webgl)).
- Recent learned methods optimise Bézier strokes against CLIP ([CLIPasso](https://arxiv.org/abs/2202.05822)), or a single B-spline against diffusion-model guidance ([Magne et al. 2026](https://arxiv.org/abs/2606.01910)). Both aim at recognisable outlines rather than tone-accurate fills, and both need heavy models, so they suit a lightweight browser driver poorly.

The closest work to "fill between the lines with one tidy path" comes from fabrication, not art. **Connected Fermat Spirals** splits a region into sub-regions and fills each with an in-and-out spiral whose start and end sit together on the outer boundary. It then joins them into one continuous path made mostly of long, low-curvature segments ([CFS](https://haisenzhao.github.io/CFS)). Its connection machinery has three parts: gradient-line links between successive contours, a minimum spanning tree over contour adjacency, and bottom-up joining at branch nodes. Contour nodes of degree above two mark the branch points ([Zhao et al. PDF](https://www.cs.purdue.edu/homes/bbenes/papers/Zhao16ToG.pdf)). Boeing's curvilinear pocketing uses a low-curvature spiral that starts near the centre and morphs into the boundary shape, and reports 10–30% cycle-time savings ([Modern Machine Shop](https://mmsonline.com/articles/curvilinear-tool-paths-for-pocket-machining)). The research notes suspect, without confirmation, that it rests on an elliptic PDE. If so, it is the nearest relative of the top recommendation below.

| Already used in plotter/NPR practice | No plotter or line-art fill use found in this research |
|---|---|
| TSP, Lloyd/CVT, OT for **points**, Perlin flow fields, ETF+DoG edges, distance offsets, fast-marching wavefronts, Fermat spirals, Hilbert/Truchet, Gray–Scott, differential growth, CLIP/diffusion stroke optimisation | Harmonic/conductivity level sets anchored to the skeleton; tone-weighted eikonal used as Dirichlet data; Knöppel stripe phase fields; Swift–Hohenberg labyrinths; curve-shortening-flow arrival time; HEDAC/ergodic-control single strokes; kernel-norm curve relaxation in hobby tools; ΣΔ-chosen wiggles on shape-aware backbones; geodesic-Voronoi crack fills; tone-permittivity dielectric breakdown |

The right-hand column reflects searches with a limited budget, so treat it as "not found", not "proven absent". The new methods also share one idea. They feed tone into the **coefficients of the governing equation** (conductivity, wavenumber, deficit source) instead of thresholding or filtering afterwards. That is why they control spacing and topology at the same time.

## Seven ranked algorithms, from drop-in fill to single-stroke pen

The ranking weighs four things: fit to Clark's problem (gapless solid fills, no specks, ballpoint-safe spacing), novelty, build cost in a Web Worker, and risk. Notation throughout: Ω is the shape mask, d(x) its exact distance transform, S the pruned medial axis, τ(x) darkness, w the pen width, and s(x) = s_min / max(τ, τ_min) the target spacing, with s_min ≈ w for "solid". **Every run time below is an order-of-magnitude engineering estimate from the research notes. None has been benchmarked** and each needs measuring.

| Rank | Method | Core equation | Tone enters as | Path topology | Est. cost (1024², JS Worker) | Novelty status |
|---|---|---|---|---|---|---|
| 1 | Harmonic-eikonal fill | ∇·(s∇u)=0, u=0 on ∂Ω, u=T on S | eikonal speed and conductivity s(x) | nested loops per lobe, rerouted to one strand | < 1–2 s | Synthesis; no plotter use found |
| 2 | Stripe-phase fill | min Σ\|ψⱼ − e^{iηᵢⱼ}ψᵢ\|² | stripe frequency ω = 2π/s | long stripes, branch points become hairpins | 1–20 s | 2015 surface method; plotter use not found |
| 3 | HEDAC ink-debt pen | αΔu − βu + m = 0, ż ∝ ∇u | deficit source m = τ/w − coverage | one stroke per component | 2–10 s | Robotics coverage; plotter use not found |
| 4 | Swift–Hohenberg imprint fill | ∂ψ/∂t = [ε − (k_c²+∇²)²]ψ − ψ³ | wavenumber k_c = π/s | labyrinth rolls, few loops | seconds (warm start) to minutes | Physics only in search results |
| 5 | Curvature-flow arrival fill | MBO: χ ← [G_σ∗χ > ½] | hybrid speed ακ + β/s | nested loops that round off | seconds to tens of seconds | Not found for plotters |
| 6 | ΣΔ / FM wiggle layer | e ← e + tᵢ − h; mᵢ = round(e/2a) | extra wiggle length per cell | inherits backbone | < 0.5 s | AM/FM squiggles exist on scanlines/spirals only |
| 7 | Kernel-norm relaxation polish | min ‖h⋆(π − µ_curve)‖₂ | target measure π = τ | keeps input topology | 3–15 s | Published maths; not in plotter tools |

### 1. Harmonic-eikonal fill: offsets that close properly and cannot speck

This method keeps the look Clark asked for, "follow contours and fill them in", and replaces the field underneath with one whose topology is guaranteed. It combines three ideas from the notes into one recipe:

- a tone-weighted eikonal, which gives the right line count
- a conductivity equation, which gives the right local spacing
- a Dirichlet condition on the skeleton, which closes the centre

```
(A) |∇T| = 1/s(x),  T = 0 on ∂Ω                      (fast sweeping; T counts pen lines)
(B) g = smooth₁D( T restricted to S )                 (S = pruned medial axis)
(C) ∇·( s(x) ∇u ) = 0  in Ω \ S,   u = 0 on ∂Ω,   u = g on S
(D) strokes = { u = k + ½ },  k = 0 … ⌊max g − ½⌋
```

The construction is exact in the simplest case. In a uniform strip, flux conservation along a cross-section gives s·u′ = const. So u′ ∝ 1/s, and with u = T on the skeleton, u reproduces T exactly: lines sit exactly s apart, with the outermost line s/2 inside the outline so the ink edge lands on the outline. Everywhere else u is a smooth weighted-harmonic blend rather than a creased distance. The maximum-principle argument from the first section means a closed level loop must enclose part of S. Free-floating islands therefore cannot occur. The only small loops left sit around genuine local maxima of g along the skeleton, i.e. lobe centres. There is at most one per lobe, and it shrinks onto the centre point instead of leaving a gap. Smoothing g along S in step (B) removes noise maxima before they can become loops. Where the thickness varies, a level line runs out of room at the point where g = k + ½ on the skeleton and joins its mirror image on the other side. That makes a clean hairpin in a tapering limb instead of a stranded island. Wherever the residual g − (K + ½) exceeds about 0.75, the leftover band along the skeleton is wider than about 1.5 spacings. Fill it with a single skeleton stroke there, reusing the existing centreline code. The research notes attribute a sharper statement to Walsh's theorem: harmonic measure on a doubly connected domain has no critical points at all, so an untoned version gives exactly one loop per level. That theorem was not checked against a source. The design does not depend on it.

Implementation is all raster and all O(N):

1. Compute T by fast sweeping: four Gauss–Seidel sweeps with the Godunov upwind update, repeated a few times.
2. Prune S. Keep axis points whose distance value is large relative to their distance from the branch tip, so the tips stay inside Ω and corners do not drag level lines.
3. Mark outline pixels u = 0 and skeleton pixels u = g as Dirichlet.
4. Solve the variable-coefficient 5-point system, using harmonic-mean face conductivities σ_{i+½} = 2sᵢsⱼ/(sᵢ+sⱼ).
5. Use red-black Gauss–Seidel multigrid, warm-started from T itself. T is already correct in every strip-like region, so convergence should be fast.
6. Extract contours with marching squares at the half-integer levels.

To chain the loops into one path, reuse CFS's machinery. Cut each loop where a gradient line of u crosses it, and step to the next level along that gradient line ([Zhao et al.](https://www.cs.purdue.edu/homes/bbenes/papers/Zhao16ToG.pdf)). The pen then runs inward and back out as one in-and-out strand per lobe. Lobes join at the saddles of the Reeb graph, which can be built with a union-find sweep over sorted u values. Tone acts twice: s(x) sets how many lines a region needs (through T) and where they bunch up (through the conductivity). The existing "centre density" control can become a multiplier on s near S.

Expected cost is one sweep plus one masked Poisson solve, which the notes put at roughly 50–300 ms per solve at 1024². Honest novelty: no plotter or line-art use of harmonic outline-to-skeleton level sets was found. The visual result is close to a very well-behaved contour fill, so the novelty lies in the topology guarantee rather than the look. CAM literature on "harmonic" or "Laplacian" toolpaths was not searched and may contain close relatives.

### 2. Stripe-phase fill: spacing that repairs its own topology

Knöppel, Crane, Pinkall and Schröder compute stripe patterns as global minimisers of a convex quadratic energy. In practice that means the smallest eigenvector of a sparse SPD matrix with graph-Laplacian sparsity. The user sets orientation and **spatially varying (even discontinuous) spacing**, and "branch points are automatically inserted" to achieve both. The listed applications are texture, design and art, not hatching or plotting ([Stripe Patterns](https://www.cs.cmu.edu/~kmcrane/Projects/StripePatterns/)). Ported to a pixel grid, this becomes a fill whose lines stay one spacing apart right through the middle. Where the width is not a whole number of spacings, the energy inserts a dislocation, a single stroke ending between two neighbours, instead of a void. A tiny closed stripe costs a lot of energy, so specks are suppressed variationally.

```
z = e^{2iθ} on ∂Ω (θ = outline tangent),  Δz = 0      → line field X (normalise)
ω(x) = 2π / s(x)
η_ij = ½(ωᵢXᵢ + ωⱼXⱼ)·(xⱼ − xᵢ)                        (target phase step per edge)
E(ψ) = Σ_ij |ψⱼ − e^{iη_ij} ψᵢ|²   (conjugate ψᵢ where ⟨Xᵢ,Xⱼ⟩ < 0),  ‖ψ‖ = 1
strokes = { arg ψ ≡ 0 }   →  marching squares on Im ψ = 0, keep Re ψ > 0
```

The direction field follows Crane's boundary-aligned recipe: fix the boundary values, move them to the right-hand side, and solve a Laplace equation ([Globally Optimal Direction Fields](https://www.cs.cmu.edu/~kmcrane/Projects/GloballyOptimalDirectionFields/)). On a flat raster that is just two real Poisson solves on z. Setting X along ∇d makes stripes run parallel to the outline, a contour-like fill that heals itself. Rotating X by 90° gives shape-combed hatching. A 4-direction cross field adds a second family that is drawn only where tone passes a threshold, so darkness chooses 0, 1 or 2 families while spacing varies continuously.

Solve by inverse power iteration ψ ← A⁻¹ψ/‖·‖, about 10–20 outer steps, each a preconditioned conjugate-gradient solve. A cheaper variant pins the outline as a stroke with a soft term μΣ_{∂Ω}|ψᵢ − 1|². That turns the problem into one linear solve, (A + μP)ψ = μ𝟙. Zeros of ψ are the branch points. At each one, join the ending stroke to a neighbour with a U-turn, so dislocations become hairpins rather than pen lifts.

The paper's closed-form interpolant draws stripes well above mesh resolution ([Stripe Patterns](https://www.cs.cmu.edu/~kmcrane/Projects/StripePatterns/)). A coarse grid of 2–4 nodes per stripe period therefore suffices, and the notes estimate 1–5 s at 250k unknowns. Novelty: the maths dates from 2015 and targets surfaces. The plotter application was not found, and the notes did not check whether a JavaScript port exists.

### 3. HEDAC ink-debt pen: one stroke that hunts for missing ink

Ergodic coverage control makes a trajectory's time-average match a target density. For a pen moving at constant speed, time-average equals path-length density, which is ink. HEDAC (Ivić, Sikirica, Crnković) solves a screened-Poisson potential αΔu − βu + m = 0 on the real domain. It uses Neumann conditions on every boundary, so the gradient never points out of the shape, and it moves the agent by dz/dt = |v|·∇u/‖∇u‖. The system matrix is constant, so it can be factorised once ([Ivić et al.](https://ar5iv.labs.arxiv.org/html/2109.10756)).

The published target is m = m₀e^{−c}, which never reaches zero. The plotter version should use an exact ink-debt form instead:

```
m(x) = max(0, τ(x)/w − c(x))           (c = length-density already drawn, splatted with radius w/2)
αΔu − βu + m = 0,  ∂u/∂n = 0 on ∂Ω     (screening length ℓ = √(α/β) ≈ 3–10 mm)
θ_{n+1} = θ_n + clamp(∠∇u − θ_n, ±κ_max·ds);   x_{n+1} = x_n + ds·(cos θ, sin θ)
```

Re-solve on a coarse grid (about 0.4 mm/px) every 1–2 mm of travel, with a few warm-started SOR sweeps or one V-cycle. The solver is the method-1 multigrid with an added −β term.

The behaviour addresses both complaints directly. The potential peaks wherever debt remains, including the very centre of a shape, so the pen keeps being pulled there until the centre is inked. A single agent makes one long stroke per connected component. Fragments of debt smaller than about (3 mm)² can be zeroed before solving so they never trigger a visit.

Overdraw comes from transit through finished areas. Control it with a pen-up rule: once the debt under the pen has stayed near zero for 2–3 w of travel, lift, jump to the maximum of u in that component, and lower again. A second-order law smooths zig-zags. Mathew and Mezić's ü = −F_max(cv + B)/‖cv + B‖ uses c to trade speed for smoothness ([Mathew & Mezić](https://mgroup.me.ucsb.edu/sites/default/files/publications/mathew10metrics.pdf)). The look is meandering, roughly evenly spaced "rivers" that fill one region and move on. That is genuinely different from hatching, spirals or offsets.

The Fourier alternative, spectral multiscale coverage, is even cheaper per step. With modes 0–50 per axis, its coverage error falls roughly as O(1/t) ([Mathew & Mezić](https://mgroup.me.ucsb.edu/sites/default/files/publications/mathew10metrics.pdf)). Its cosine basis lives on the bounding box, though, so it leaks past concave outlines unless reflected off ∇d. The ink budget is easy to sanity-check: a solid 100 × 100 mm square at 0.5 mm spacing needs about 20 m of line. Novelty: the method comes from robotics. The notes recall, unverified, that T. Murphey's lab published ergodic robot "visual rendering" around 2016, which must be checked before claiming ergodic drawing is new. No tone-fill use in plotter tools was found.

### 4. Swift–Hohenberg imprint fill: organic labyrinths with no centre hole

Swift–Hohenberg, ∂ψ/∂t = [ε − (k_c² + ∇²)²]ψ + δψ² − ψ³, relaxes to stripes (rolls) when δ = 0 and to hexagons at δ ≈ 0.1. Starting from random noise, the stripes carry dislocations and grain boundaries. A semi-implicit pseudo-spectral step, ψ̂(t+τ) = [ψ̂/τ + N̂]/(1/τ − L(−k²)), is described as "sufficient for most purposes". The reference run uses ε = 0.3 and τ = 0.01 on a 256² grid ([Münster SH notes](https://www.uni-muenster.de/Physik.TP/archive/fileadmin/lehre/NumMethoden/SoSe10/Skript/SH.pdf)).

For a pen, each wavelength holds two zero crossings, so set λ = 2s, i.e. **k_c(x) = π/s(x)**. Lines ψ = 0 then sit one pen spacing apart. Confine the pattern by making ε negative outside the mask (a subcritical "quench"). Seed outline-parallel rolls by warm-starting from ψ₀ = A·cos(π d/s) or adding a weak forcing β·cos(k_c d), with β ≈ 0.02–0.1. Physics papers show that directional quenching and spatially non-uniform forcing do control stripe orientation ([arXiv 1708.03815](https://arxiv.org/pdf/1708.03815); [arXiv 2008.00319](https://arxiv.org/pdf/2008.00319)). Applying this to masks is an untested proposal.

The dynamics then heal the medial-axis region with Y-junctions and dislocations instead of a hole. The step that matters is the cubic saturation. Band-pass-filtered noise has the same preferred wavelength, but its zero sets look like random-wave nodal lines full of small loops. SH's −ψ³ term turns them into long aligned rolls, which also makes it far less speck-prone than Gray–Scott.

Variable k_c needs care: keep a constant reference k₀ in the implicit operator and move the correction into the explicit term. A Caltech demo evolves on a 32² mesh and interpolates to 256² for display ([Caltech SH demo](https://www.its.caltech.edu/~mcc/Patterns/Demo4_1.html)), which supports running coarse and contouring at sub-pixel accuracy. Cold starts could take minutes in plain JS. The warm start should cut that to roughly 100–300 steps, and WebGPU would make it interactive. A search for SH used with plotters returned only physics sources. An Ohta–Kawasaki (block-copolymer) cousin maps tone to morphology instead: labyrinth in the darks, dashes in the mids, nothing in the lights. It brings the speck risk back in the light tones, though.

### 5. Curvature-flow arrival fill: corners that dissolve toward a round core

Curve-shortening flow moves each point along its normal at a speed proportional to curvature. Grayson showed that every embedded plane curve becomes convex, and Gage–Hamilton showed that it then shrinks to a round point. Enclosed area falls at exactly 2π per unit time. One numerical scheme, from Merriman, Bence and Osher, is just repeated filtering and thresholding of the binary interior ([Curve-shortening flow](https://en.wikipedia.org/wiki/Curve-shortening_flow)).

On a raster the method is a loop. Repeat χ ← [G_σ∗χ > ½] and record, for each pixel, the step at which it switches off. Then contour that arrival time T. Because the flow never splits a curve, T has a single maximum, and its level sets are single nested loops with no islands. Grid pinning at thin necks is a caveat, so keep σ ≥ 1.5 px.

Snapshots at equal time steps are spaced unevenly, but the area law gives a fix: choose Δt_k = p·L(t_k)/(2π), where L is the current perimeter. That gives exact spacing on a circle and correct average spacing elsewhere. A hybrid speed V = ακ + β/s(x) brings in tone. The look starts at the outline and rounds off progressively into ellipses and circles toward the core, so sharp letterforms soften organically. The cost grows with (max d/σ)², which can mean thousands of blur steps on fat shapes. Use narrow-band updates or a coarse grid. Novelty: CSF is standard in image scale-space theory, and no plotter use was found.

### 6. ΣΔ wiggle layer: exact tone carried along any backbone

Sigma-delta modulation turns any backbone path (method 1's chained loops or method 3's meander) into a tone carrier. Walk the backbone in cells of length h ≈ 2–4 w. Each cell's ink target is tᵢ = τᵢh²/w. Accumulate e ← e + tᵢ − h, draw mᵢ = round(e/2a) extra half-wiggles of amplitude a ≤ h/2, and subtract what was drawn. The integrated ink error stays bounded, so the mean tone is exact while the texture shifts from straight, to zig-zag, to dense zig-zag. Riemersma's weighted error queue (length 16, oldest error weighted 1/16) can replace the plain integrator to bound error memory ([Riemersma](https://www.compuphase.com/riemer.htm)). A frequency-modulated carrier is the continuous alternative: ink per area ≈ 2f, so set f = τ/(2w). Amplitude-modulated squiggles on scanline and spiral backbones already exist ([plotterfun](https://github.com/graza/plotterfun)). Putting them on shape-aware backbones, with the wiggle count chosen by ΣΔ, appears unused. It is trivially cheap.

### 7. Kernel-norm relaxation: a final polish toward perceptual tone

Chauffert et al. treat a continuous line drawing as a measure to be projected onto the image under the norm N_h(µ) = ‖h⋆µ‖₂, where h models the eye's point-spread function. This is a valid norm whenever every Fourier coefficient of h is non-zero ([Chauffert et al.](https://ar5iv.arxiv.org/html/1509.00229)). Lebrat et al.'s semi-discrete OT version produces smooth curves under speed and acceleration constraints, but it took 313 s for a 100k-point "curvling" ([Lebrat et al.](https://ar5iv.labs.arxiv.org/html/1804.08356)). The FFT route is far cheaper in JS:

1. Splat the curve's arc length onto the grid.
2. Form the residual r = π − µ.
3. Compute Φ = h⋆h⋆r with one forward and one inverse FFT.
4. Move each vertex along the normal component of ∇Φ.
5. Re-project onto the constraints: uniform resampling, a turn-angle clamp, d(xᵢ) ≥ w/2, and short-range repulsion at spacing w.

Thirty to a hundred iterations polish a HEDAC or harmonic-fill path toward perceptually correct tone without changing its topology. The maths is published, but it has not been seen in plotter tools.

### Stylistic extras worth a prototype once the core fill works

These rank below the core fills, either because they cannot hit tone exactly or because they create overdraw or pen lifts. They still give distinctive looks.

- **Geodesic-Voronoi crack fill.** Fast-march from blue-noise seeds with speed tied to tone, record where fronts collide, and draw that planar graph as an Eulerian tour. The look is dried mud or cell tissue.
- **Tone-permittivity Lichtenberg growth.** A dielectric-breakdown model with ∇·(ε(x)∇φ) = 0 and ε = τ. This model family is already known for Lichtenberg figures ([Lichtenberg figure](https://en.wikipedia.org/wiki/Lichtenberg_figure)). Its trees need outline-drawing or lifts to avoid overdraw.
- **Larmor curl fill.** Integrate θ′ = B(x) with B rising with darkness. Grad-B drift then marches the curls along iso-tone contours.
- **Underdamped Langevin strokes.** Their path-length density matches the target exactly in the limit, but they converge diffusively and re-cross themselves.
- **Conformal annulus combs.** Harmonic coordinates on Ω∖S give outline-to-skeleton "teeth". A related near-conformal warp of ornament into pen strokes exists ([Polke, Bridges 2023](https://archive.bridgesmathart.org/2023/bridges2023-165.pdf)).
- **Shape-driven Celtic or braid fills.** Knot strands built on a tone-density mesh, extending established Celtic generation ([Kaplan & Cohen](https://diglib.eg.org/handle/10.2312/EGWR.EGWR03.009-019)).
- **Low-mode Chladni partitions.** Nodal lines splitting a shape into cells, each filled by a core method. Chladni patterns have so far served as textures rather than strokes ([Dashti et al.](https://diglib.eg.org/bitstream/handle/10.2312/cgvc20221172/055-063.pdf)).

## Four shared kernels make the whole shortlist buildable in order

The shortlist runs on four raster primitives, and building them once makes each later method cheap:

- a masked, variable-coefficient Poisson/Helmholtz multigrid
- fast sweeping for the eikonal equation
- a semi-implicit FFT stepper
- marching squares followed by polyline chaining, Ramer–Douglas–Peucker simplification, and nearest-neighbour ordering with path reversal and endpoint merging, which Fogleman's plotter basics describe as the standard way to cut pen-up travel ([Fogleman](https://medium.com/@fogleman/pen-plotter-programming-the-basics-ec0407ab5929))

Size grids by pen spacing, not by image resolution. That means about 2–3 px per spacing for Poisson and eikonal contouring, 2–4 nodes per stripe period, and about 8 px per SH wavelength, which typically lands between 512² and 1300². Two other rules apply to every method. Any part of the shape narrower than about w cannot be area-filled and should fall back to the existing centreline mode. The ballpoint's real solid-fill spacing, and how much overdraw the media can take before it scores, were not found in any source, so a printed calibration strip should set s_min before anything else.

| Order | Build | Reuses | What it proves |
|---|---|---|---|
| 0 | Heat-smoothed distance plus skeleton closure stroke in the current fill | existing EDT and MA | Confirms the crease/extrema diagnosis within an afternoon |
| 1 | Harmonic-eikonal fill with CFS-style gradient-line rerouting | multigrid, fast sweeping, marching squares | Gapless, speck-free solid fills with tone |
| 2 | Stripe-phase fill (outline-parallel, then combed, then cross-field) | multigrid/CG, Poisson direction field | Self-healing spacing and a new hatched look |
| 3 | HEDAC ink-debt pen with pen-up rule | the same multigrid plus a −β term | One continuous stroke per shape |
| 4 | ΣΔ/FM wiggle layer on outputs 1 and 3 | none | Exact tone texture at near-zero cost |
| 5 | Swift–Hohenberg imprint fill | FFT stepper (WebGPU optional) | The organic labyrinth style |
| 6 | MBO curvature-flow fill | separable blur | Rounded-core variant |
| 7 | Kernel-norm FFT relaxation polish | FFT stepper | Perceptual tone refinement on any path |

## Conclusion

The bigger shift is in the question being asked. "Which pattern should fill this shape?" gives way to "which field has the right critical points?" A distance field's local maxima are noise, and every one of them becomes a speck. A field governed by a maximum principle, or by an energy that penalises closed stripes, has only the critical points the shape really requires, so the specks and the centre gap disappear rather than being filtered. A single principle also ties the dynamical branch together. Spectral coverage minimises a Sobolev H^{−3/2} norm of (target − drawn) ([Mathew & Mezić](https://mgroup.me.ucsb.edu/sites/default/files/publications/mathew10metrics.pdf)). On the notes' own reading, HEDAC and the kernel-projection methods minimise the same kind of smoothed residual with different kernels. That gives Clark an open design space: choose a kernel and a set of pen constraints, then let the pen pay off its ink debt.

The originality lies in the couplings rather than in the equations, which are all published. Tone drives conductivity, wavenumber or ink debt. The skeleton serves as a boundary condition rather than as a stroke. And CFS-style rerouting, built for 3D printing, gets applied to fields that were never contoured for a pen before. That is a defensible kind of invention for a hobby driver. Two caveats apply. Claiming a first in public would need targeted checks of CAM harmonic toolpaths, Boeing's underlying PDE and ergodic robot-drawing papers. And every timing in this report remains a guess until it is benchmarked in Clark's own Worker.
