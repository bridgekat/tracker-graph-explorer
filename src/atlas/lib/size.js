/* The radius of a star, in world units, from the three metrics of its declaration: `size`
   (the compiled proof term), `chars` (its source code) and `lines`. The star's area is
   proportional to their weighted geometric mean, so twice the size, the code and the lines
   is twice the light. The build lays the stars out with it and the page draws them with it.
   A declaration without source of its own has no chars and no lines. */
export const starRadius = (size, chars, lines) =>
  Math.sqrt((1 + size) ** 0.6 * (1 + chars) ** 0.3 * (1 + lines) ** 0.1) / 16;
