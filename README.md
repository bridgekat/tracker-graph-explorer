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
Mathlib, Lean core and every other dependency — with the edges between them. That is too much
to draw as boxes: a GRH export has 505,348 declarations and 21,926,530 edges. The atlas draws
it as a map instead, with one point per declaration.

```
lake exe tracker graph --workspace | gzip > workspace.json.gz     # in the Lean project
npm run atlas -- workspace.json.gz site/                          # here: the page and its data
npx serve site                                                     # or any static server
```

`site/` is a static site: `index.html` and the data beside it. It works from any static
server, GitHub Pages included, but not from `file://`, since the page fetches its data.
`index.html?data=path/` reads data from another directory.

- **The map.** The largest dependency (Mathlib) is a disk at the centre, the Lean toolchain is
  a ring around it, and the project and the other packages are disks outside the ring. Every
  point takes the same area, so the size of a region is the number of declarations in it.
  Inside a region, the module tree divides the space; colour says which package and area.
- **Zoom** with the wheel, a pinch, the + and − buttons, or a double-click. Click a region seen
  from far away to go into it. Area names appear first, then module names, then declarations.
- **Select** a point, or a search result (`/` focuses search), to see what it uses (blue) and
  what uses it (orange), on the map and in the pane. The pane groups the neighbours by package
  area and lists the rarest first: a declaration that nearly everything uses, such as `Eq`,
  says less about this one than one that few use. Click a neighbour to go to it. The back
  button and the trail at the top of the pane return along the way. The address bar holds
  the selected declaration's name, so a link opens the map on it.
- **Large neighbourhoods.** At most 2,500 lines are drawn in each direction, to the rarest
  neighbours; past that, one thick line per area carries the count.

What the page loads: `meta.json` and `points.bin.gz` for the first frame (3.1 MiB for GRH),
then `names.json.gz` (2.4 MiB) for search and labels. Each selection then fetches one of 256
"uses" files and one of 256 "used by" files, and the export's other fields for that
declaration (plan state, size, doc comment) if it has any. `scripts/build-atlas.mjs`
describes the files and the layout, and checks every edge it writes against the export.

```
npm run test:atlas -- site/ [screenshot-dir]
```

drives a built site in headless Chrome. The server it runs logs every file the page asks
for, which is how it checks that the first frame loads no edge files and that a selection
loads one file in each direction. Its walk checks are written against the GRH workspace.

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
