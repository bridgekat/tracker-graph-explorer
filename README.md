# tracker graph explorer

An interactive drawing of the dependency graph that
[`tracker graph`](https://github.com/bridgekat/tracker) exports for a Lean project. It is one
self-contained HTML file: open it, give it a graph, and walk from the areas of the library down to
a single theorem and everything it rests on.

## Quick start

Export a graph from the Lean project:

```
lake build
lake exe tracker graph --all --metrics > graph.json                 # every declaration, with sizes
lake exe tracker graph --all --under Numlib.Analysis > graph.json   # one part of the tree
```

Then build and serve the page:

```
npm install
npm run build        # writes index.html
npm run dev          # or: a dev server that reloads on save
```

Load the graph by dropping `graph.json` (or `graph.json.gz`) on the page, using *Open graph JSON*,
pasting it, or opening `index.html?graph=graph.json`. Nothing is uploaded; the file stays in the
browser.

## Reading the drawing

- **Boxes.** The page starts with one box per area of the library. A module opens in place into a
  container holding its submodules and declarations; the rest of the drawing moves aside.
- **Left to right.** Every box sits to the right of what it depends on. A dashed edge is one the
  layout had to draw backwards because of a cycle between containers.
- **Colour.** Declarations are coloured by kind (definition or theorem), modules by area. The
  filled share of a box is how much of it is proved, counting planned declarations (or all
  declarations when none are planned).
- **Outlines.** Planned declarations have solid outlines; declarations no plan
  names have dashed outlines. A coloured outline marks a declaration that is marked wrong or rests
  on extra axioms.
- **The number on a box** is chosen with the **Count** dropdown at the bottom: declarations, lines
  of source, characters of source, or term size. A module shows the total over everything under
  it. All but the first need a graph exported with `--metrics`.

## Moving around

| action | how |
|---|---|
| Open or close a module | the ＋/− at the left of its box, or Enter |
| Highlight everything a box touches | click it; click again, Escape, or click the background to clear |
| Show one declaration's neighbourhood | the ‹·› control at the left of its box, or Enter |
| Pan and zoom | drag and scroll; *Fit*, or double-click the background, fits the window |
| Open the whole tree to a depth, or show every edge | right-click the canvas (or Shift+F10) |
| Find a module or declaration | the search in the index pane |

A **neighbourhood** draws one declaration's complete cone: everything it depends on and everything
that depends on it. The card at the top leads back to the full graph as you left it.

The **index** (left) is the module tree with search; the **detail** pane (right) shows the
selected module and declaration names, the selected node's doc comment, and links to related nodes.
The names link to API docs when available. Both panes can be resized or folded.

The URL fragment names the selected node, so a link opens the page at that node:

```
index.html#Numlib.Krylov                               a module
index.html#Numlib.Krylov.CR,CR.isMinResidualIterate    a declaration, after its module
```

## Publishing a page for one project

A build can bake a graph into the page, so a project's CI can publish a page about its own graph:

```
TRACKER_GRAPH=graph.json TRACKER_DOCS=docs TRACKER_REFERENCES=references.json npm run build
```

- `TRACKER_GRAPH` embeds the graph (gzipped). The page opens on it, offers it as a download, and
  no longer accepts other graphs.
- `TRACKER_DOCS` is the root of a [doc-gen4](https://github.com/leanprover/doc-gen4) site; the
  detail pane then links modules and declarations to their API docs. It requires
  `TRACKER_GRAPH`.
- Set `TRACKER_REFERENCES` to doc-gen4’s generated `doc-data/references.json` to enable citations.
  It links `[key]` and `[label][key]` to the API docs References page and supplies doc-gen4’s
  display tags for bare citations. It requires `TRACKER_DOCS`.

Paths in `TRACKER_GRAPH` and `TRACKER_REFERENCES` are relative to the directory running the build
unless they are absolute.

`.github/workflows/pages.yml` publishes the plain page (no graph baked in) to GitHub Pages on
every push to `main`.

## The workspace atlas

`tracker graph --workspace` exports every declaration of a built Lake workspace — the project,
Mathlib, Lean core and every other dependency — with the edges between them. The atlas draws the
part the project needs as a star map. GRH has 505,348 declarations, of which 125,572 are stars.

```
lake exe tracker graph --workspace --metrics | gzip > workspace.json.gz     # in the Lean project
npm run atlas -- workspace.json.gz site/ titles.json comparator.json declaration-data.bmp   # here: the page and its data
npx serve site                                                              # or any static server
```

The export starts with a format number. The build refuses an export with another number or with
none, so tracker and this repository must be at versions that belong together.

`site/` is a static site: `index.html` and the data beside it. It works from any static
server, GitHub Pages included, but not from `file://`, since the page fetches its data.
`index.html?data=path/` reads data from another directory.

Every star (declaration) belongs to a galaxy (module group). The proof is the main goal and every project declaration it uses. Lean's own dependencies decide its order, colours and light (importance) in every shape. No person or agent ranks anything by hand.

- **The main goal** is the first of the `theorem_names` in a [Comparator](https://github.com/leanprover/comparator) configuration file, if one is given. A `"#main"` entry in the titles file comes before that. Without either, it is the theorem that uses the most project declarations. A name that is not a declaration of the project stops the build.
- **Shapes.** The Appearance panel offers four shapes, each in 2D and 3D. The key 3 switches between 2D and 3D.
  - **River** (flow layout in dependency order): the proof flows from the basic definitions, on the left, to the main goal. In 3D, higher is later in the proof, and the libraries lie below its source.
  - **Rising sea** (layered layout in dependency order): the libraries are the sea bed (base layer), and the five parts of the proof are five terraces, or rings in 3D (dependency layers), above it. The main goal is the last rock the sea covers.
  - **Spiral** (spiral layout in dependency order): the river winds inwards in 2D, and up round one axis in 3D.
  - **Nut** (concentric layout in dependency order): "In the centre" chooses the main goal or Mathlib. With the main goal in the centre, nearer to the centre is later in the proof. With Mathlib in the centre, further out is later, and the main goal is on the outer shell (outer layer).
- **Let the sea rise** steps through the proof in dependency order. The sea level (position in the dependency order) rises over 16 seconds, or follows the bar. It can pause and go on. Each galaxy the water reaches sends out one soft ring, and a star lights up as the water reaches it. Under the water a star wavers a little, as if seen through it, and soft light from the floor of the water passes over it. Once risen, the sea stays up and its surface fades where it is; "Lower the sea" brings the surface back and lets the water go down to its rest. The water is nearly clear, like Apple's Liquid Glass: a few long swells and small waves bend the stars behind it and give it a sheen toward the horizon. In the River and the Spiral the button is **Let the river flow**: the water flows along the course of the river, in 2D and 3D, led by a soft light at its front. In the Nut, the dry centre is an air bubble in the water when the main goal is in the centre, and the water grows from the centre like a drop when Mathlib is in the centre. With reduced transparency the water is more solid.
- **Movement.** "Fixed" keeps the 3D view from turning, and a drag moves it. "Manual" turns the 3D view by a drag; Shift and drag move it. "Manual + drift" also lets the view drift by itself, slowly: in 3D it turns once in about 4.4 minutes, and in both views it sways and comes a little nearer. In the River and the Spiral it floats down the course and back instead, and faint streaks of light travel along the river's lines toward the main goal. It rests while the reader drags, zooms, points at a star or reads about one, and with reduced motion.
- **Stars.** Every declaration the project has or needs is one star, and no two stars touch: the build checks every pair. A theorem or lemma has a white centre and a glow in the colour of its galaxy. On a light page light is ink: a star has a deep centre in place of a white one, a plain star is pale, and a star needs more room to be drawn by itself, so that the sky stays open. A definition, structure or class is silver-white, and has a thin circle around it from near by. A project declaration outside the proof is faint. A library declaration is a pale light, brighter the more the project uses it. Unused library declarations are hidden. A red triangle marks a project declaration that is not fully proved. Now and then a star, chosen at random from the project, Mathlib and the other libraries, twinkles for a few seconds; the choice changes over time.
- **Light (importance).** The more depends on a star, the brighter it is, on a log scale. For a result this is how many declarations the main goal needs only through it. For a definition it is how many declarations of the proof use it directly. The strongest results also have fine rays. For a library declaration it is the cube root of how many declarations of the proof use it directly, against the most of any. From afar the light of a library area follows the uses of the whole area, by the same cube root, however many stars it has. Mathlib and Lean core share one scale. The pane gives the exact count.
- **Size.** The area of a star is proportional to `(1 + size)^0.6 · (1 + chars)^0.3 · (1 + lines)^0.1`. This is a weighted geometric mean of the three metrics. `size`, the length of the compiled proof term, counts most, then `chars`, then `lines`. The same formula (`src/atlas/lib/size.js`) holds for the project and the libraries, in the layout and on the page, and at every zoom. A geometric mean suits the metrics because they span very different ranges: in GRH, `size` runs from 2 to 2,087,092 and `lines` from 1 to 159. The eye compares areas, so the formula sets the area. A declaration without source text of its own has no `chars` and no `lines`. Point at a star to read its three numbers. The export needs `--metrics`.
- **From far away** a star is seen by itself only where it is at least 6 pixels from any brighter one. A definition counts 0.6 of its brightness here, so that results come first. The others form a faint haze in the colour of their galaxy, which thins out as the map shrinks, so no galaxy gets brighter. The map stops at half of its opening size.
- **Galaxies.** Each area of the project, such as `Lib.Weil`, is a galaxy with dark sky around it, and so is each area of Mathlib and of `Init`, and each other library. The declarations that at least half of the proof passes through are a galaxy of their own, the last steps. In the River the other project galaxies stand in the order with the fewest dependencies against the flow. Click one to see its most important declarations, the main theorems it uses from Mathlib, the galaxies it depends on and is used by, and the titles of its modules.
- **Colours.** "Spectrum" gives the project galaxies the seven colours of the spectrum, subdued. A galaxy's colour comes from its place in Lean's module names, by a formula without anyone's judgement. The top-level module, `Lib` or `New` in GRH, gives the family of colours, and the family with more declarations comes first. Inside a family the shades follow the proof, and neighbours also differ in lightness. The last steps have no folder, so they take the family they use most. "One colour" offers any hue: Red, Orange, Yellow, Green, Blue, Indigo and Violet at hand, a slider over the whole spectrum, and the system's colour picker. Each has its own dark and light shades, from pale to deep along the proof. A change of colours blends every star, line and glow from the old colour to the new in OKLab, in about 0.7 seconds; a change of theme cross-fades the whole window. The libraries are grey. `src/atlas/lib/look.js` holds the formulas and the two themes.
- **Appearance.** One panel holds View, Shape, In the centre, Movement, Theme (System, Light or Dark), Colours and Accent, the colour of the buttons, links and chosen controls. The browser remembers the choices, and an address such as `?view=3d&shape=sea&turn=auto&colours=one&hue=300` opens with them (a hue in degrees, or a name such as `Violet`). With reduced motion every change is at once.
- **Where the libraries are.** All areas of Mathlib are together on the left of the river. The areas of `Init`, the other libraries, and the names of the unused ones are a closed ring around them. Dark sky parts them from the proof.
- **Titles of the map** are in Geist. The weight says what one names: a library, a galaxy or a module. A declaration is in monospace. The title of a library area is brighter the more the proof uses the area.
- **Rankings.** The pane lists declarations by numbers read off Lean's data, in groups: the proof's importance, links between areas, size, reading difficulty and possible improvements, and for Mathlib what the proof uses most, what it contributes, where it is used and its overlap with the project. Open one, and the light of every star is its place in it. The size of a star that has room is the number, in pixels of the screen. The first ten carry their place and name. Point at a row, or reach it by keyboard, to see its star or module. In a list that counts dependencies it also shows the lines that the number counts. The pane of a star gives its place in every list. Use these lists as hints: a long or large proof can still be a good proof. doc-gen4's index, `declaration-data.bmp`, is optional: with it, instances and the links between structures are left out of the lists of the most used.
- **Titles.** A JSON file from module names to titles, such as `{ "Lib.Weil": "Weil representation and theta lifts" }`, may be given. A galaxy without a title shows its module name. The titles file, the Comparator file and doc-gen4's index may come in any order, and all are optional.
- **The bright lines** (the dominator tree) join each star to the next one that all its contribution flows through. They are brighter the more flows.
- **Links.** A faint curve joins two project galaxies when lines run between them. With a galaxy open, all its links are bright.
- **Lines** between project declarations are always drawn. One is left out when a longer chain of dependencies already implies it, so every dependency is still a line or a chain of lines. A line between two galaxies runs to the rim of its galaxy, along the link, and from the rim of the other galaxy, so no line crosses the dark alone.
- **Lean declaration.** With `"#docs": "../docs/"` in the titles file, the address of the project's doc-gen4 pages, the pane of a star shows its Lean declaration, and above it the official doc comment ("Natural language"), with its formulas typeset. Where there is no doc comment, the pane says so, and nothing is generated. There is also a link to its documentation and to its lines on GitHub. The names in a declaration are links to their stars. The page reads the doc-gen4 page of the module when a star is selected.
- **Select** a star, or a search result (`/` focuses search), to see what it uses (blue) and what uses it (coral), libraries included, on the map and in the pane. The pane lists the rarest neighbours first: a declaration that nearly everything uses, such as `Eq`, says less about this one. At most 2,500 lines are drawn in each direction, to the rarest neighbours; past that, one thick line per area carries the count. The address bar holds the selected declaration's name. At the head of the pane, the back button returns to the view before (or press Esc), "Recent" lists the stars visited, and "Whole sky" leaves the selection; under a star's name, its galaxy is a link.
- **Zoom** with the wheel, a pinch, the + and − buttons, or a double-click. Galaxy titles appear first, then module names, then declarations. On a touch screen one finger turns or moves the view and two fingers zoom.

What the page loads: `meta.json`, `points.bin.gz` and `lines.bin.gz` for the first frame, then
`names.json.gz` for search and labels and `ranks.bin.gz` for the rankings. Each selection then fetches one of 256 "uses" files and one of
256 "used by" files, and the export's other fields for that declaration if it has any.
`scripts/build-atlas.mjs` describes the files and the layout, and checks every edge it writes, and
every left-out line, against the export.

```
npm run test:atlas -- site/ [screenshot-dir]
```

drives a built site in headless Chrome. The server it runs logs every file the page asks
for, which is how it checks that the first frame loads no edge files and that a selection
loads one file in each direction. It also serves the directory beside the site, where the doc-gen4 pages may be. Its checks are written against the GRH workspace.

## Development

The page is a Svelte app built by Vite into one HTML file. The panes are Svelte components; the
canvas is plain SVG drawn by `src/lib/canvas.js`, since a full graph has too many nodes for a
virtual DOM. Layout is [ELK](https://eclipse.dev/elk/)'s layered algorithm, run in a Web Worker.

| file | contents |
|---|---|
| `src/lib/derive.js` | reading a graph: module tree, roll-ups, metrics, addresses, transitive reduction |
| `src/lib/scene.js` | which boxes and edges are visible, and their layout |
| `src/lib/canvas.js` | the SVG drawing and pointer/keyboard handling |
| `src/lib/state.svelte.js` | page state and the actions that change it |
| `src/*.svelte` | the window, panes, menus and tooltip |
| `test/ui.mjs` | end-to-end checks driving the built page in headless Chrome |

```
npm test -- path/to/graph.json     # BROWSER=/path/to/chrome if it is not found
```

The tests are written against numlib's graph (`tracker graph --all` in numlib), and look for
`numlib.json` here or one directory up when no path is given.
