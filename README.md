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
npm run atlas -- workspace.json.gz site/ titles.json comparator.json        # here: the page and its data
npx serve site                                                              # or any static server
```

`site/` is a static site: `index.html` and the data beside it. It works from any static
server, GitHub Pages included, but not from `file://`, since the page fetches its data.
`index.html?data=path/` reads data from another directory.

- **The river.** The main theorem and every project declaration it uses form a river of stars. It flows from the basic definitions on the left to the main theorem on the right. Lean's own dependencies decide the river, its order, its colours and its light. No list says what is important, because the atlas is for checking work that people and agents cannot yet judge.
- **The main theorem** is the first of the `theorem_names` in a [Comparator](https://github.com/leanprover/comparator) configuration file, if one is given. A `"#main"` entry in the titles file comes before that. Without either, it is the theorem that uses the most project declarations. A name that is not a declaration of the project stops the build.
- **Stars.** Every declaration the project has or needs is one star, and no two stars touch: the build checks every pair. A theorem or lemma has a white centre and a glow in the colour of its part of the river. A definition, structure or class is silver-white, and has a thin circle around it from near by. A project declaration outside the river is faint. A library declaration glows if the project refers to it, and is dim if only other library declarations do. A declaration the project does not need is not drawn. A red triangle marks a project declaration that is not fully proved.
- **Brightness.** The more rests on a star, the brighter it is, on a log scale. For a result this is how many declarations the main theorem needs only through it. For a definition it is how many river stars use it directly. The strongest results also have fine rays. The pane gives the exact count.
- **Size.** The area of a star is proportional to `(1 + size)^0.6 · (1 + chars)^0.3 · (1 + lines)^0.1`. This is a weighted geometric mean of the three metrics. `size`, the length of the compiled proof term, counts most, then `chars`, then `lines`. The same formula (`src/atlas/lib/size.js`) holds for the project and the libraries, in the layout and on the page, and at every zoom. A geometric mean suits the metrics because they span very different ranges: in GRH, `size` runs from 2 to 2,087,092 and `lines` from 1 to 159. An area, and not a radius, is what the eye compares. A declaration without source text of its own has no `chars` and no `lines`. Point at a star to read its three numbers. The export needs `--metrics`.
- **From far away** a star is seen by itself only where it is at least 6 pixels from any brighter one. A definition counts 0.6 of its brightness here, so that results come first. The others are dust in the colour of their galaxy, which thins out as the map shrinks, so no galaxy gets brighter. The map stops at half of its opening size.
- **Galaxies.** Each area of the project, such as `Lib.Weil`, is a galaxy with dark sky around it, and so is each area of Mathlib and each other library. The results that at least half of the river flows through are a galaxy of their own, the last steps. The other project galaxies stand along the river in the order with the fewest dependencies against the flow. Click one to see its brightest stars, the galaxies it rests on and is used by, and the titles of its modules.
- **Parts.** The order is cut into five parts, where their galaxies depend most on each other. Each part has a colour: aqua, light blue, light red, light orange or pink. A Mathlib area has the colour of the part that uses it unusually often and lies beside it. An area that every part uses is white and lies at the springs, on the left.
- **Titles.** A JSON file from module names to titles, such as `{ "Lib.Weil": "Weil representation and theta lifts" }`, may be given. A galaxy without a title shows its module name. The titles file and the Comparator file may come in either order, and both are optional.
- **The current.** Bright threads along the river join each star to the next one that all its contribution flows through. They are brighter the more flows.
- **Links.** A faint curve joins two project galaxies when lines run between them. With a galaxy open, all its links are bright.
- **Lines** between project declarations are always drawn. One is left out when a longer chain of dependencies already implies it, so every dependency is still a line or a chain of lines. A line between two galaxies runs to the rim of its galaxy, along the link, and from the rim of the other galaxy, so no line crosses the dark alone.
- **The rest of the sky.** A library with no star is a name in the dark.
- **Select** a star, or a search result (`/` focuses search), to see what it uses (blue) and what
  uses it (pink), libraries included, on the map and in the pane. The pane lists the rarest
  neighbours first: a declaration that nearly everything uses, such as `Eq`, says less about this
  one. At most 2,500 lines are drawn in each direction, to the rarest neighbours; past that, one
  thick line per area carries the count. The address bar holds the selected declaration's name.
- **Zoom** with the wheel, a pinch, the + and − buttons, or a double-click. Galaxy titles appear first, then module names, then declarations.

What the page loads: `meta.json`, `points.bin.gz` and `lines.bin.gz` for the first frame, then
`names.json.gz` for search and labels. Each selection then fetches one of 256 "uses" files and one of
256 "used by" files, and the export's other fields for that declaration if it has any.
`scripts/build-atlas.mjs` describes the files and the layout, and checks every edge it writes, and
every left-out line, against the export.

```
npm run test:atlas -- site/ [screenshot-dir]
```

drives a built site in headless Chrome. The server it runs logs every file the page asks
for, which is how it checks that the first frame loads no edge files and that a selection
loads one file in each direction. Its checks are written against the GRH workspace.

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
