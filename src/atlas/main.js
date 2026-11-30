/* The atlas page: a map of a `tracker graph --workspace` export, built into a directory
   by scripts/build-atlas.mjs. The page reads that directory from beside itself, or from
   the one `?data=` names. */
import "./atlas.css";
import { mount } from "svelte";
import Atlas from "./Atlas.svelte";

if (matchMedia("(prefers-color-scheme: dark)").matches)
  document.documentElement.classList.add("dark");

const base = new URLSearchParams(location.search).get("data") || "./";
mount(Atlas, { target: document.getElementById("app"), props: { base } });
