// A Seedelf's round picture, drawn as the wallet draws it: a copy of extension/src/ui/components/SeedelfMark.tsx's
// markDesign, so a picture here is the one the wallet shows for that name. Give an element data-mark="<asset name, hex>"
// and, if it isn't 40, data-size="<px>"; this fills it with the picture's SVG.

(() => {
  const HUES = [0, 25, 50, 120, 160, 190, 215, 250, 285, 320];
  const GRID = 5;
  const HALF = Math.ceil(GRID / 2);

  function mix(text) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return [h1 >>> 0, h2 >>> 0];
  }

  function markDesign(name) {
    const [a, b] = mix(name.toLowerCase());
    const bits = GRID * HALF;
    let pattern = a & ((1 << bits) - 1);
    const count = (p) => p.toString(2).split("1").length - 1;
    if (count(pattern) < 4 || count(pattern) === bits) pattern = b & ((1 << bits) - 1);
    if (count(pattern) < 4 || count(pattern) === bits) pattern = 0b101010110101011;
    const cells = [];
    for (let row = 0; row < GRID; row++) {
      for (let col = 0; col < GRID; col++) {
        const half = col < HALF ? col : GRID - 1 - col;
        cells.push(((pattern >>> (row * HALF + half)) & 1) === 1);
      }
    }
    return { cells, hue: HUES[(b >>> 8) % HUES.length], shade: (b >>> 4) & 1 };
  }

  function svg(name, size) {
    const { cells, hue, shade } = markDesign(name);
    const cell = 5;
    const start = (40 - GRID * cell) / 2;
    const fill = shade === 0 ? `hsl(${hue} 62% 62%)` : `hsl(${hue} 48% 72%)`;
    const rects = cells
      .map((on, i) =>
        on
          ? `<rect x="${start + (i % GRID) * cell}" y="${start + Math.floor(i / GRID) * cell}" width="${cell}" height="${cell}" rx="1" fill="${fill}" />`
          : "",
      )
      .join("");
    return `<svg width="${size}" height="${size}" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="20" fill="hsl(${hue} 32% 19%)" />${rects}</svg>`;
  }

  for (const el of document.querySelectorAll("[data-mark]")) {
    el.innerHTML = svg(el.dataset.mark, Number(el.dataset.size || 40));
  }
})();
