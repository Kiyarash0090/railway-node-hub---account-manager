/**
 * Chromium-only subtle edge refraction for 1–2 small floating Liquid Glass
 * hero surfaces (e.g. the mobile capsule tab bar). Safari and Firefox keep
 * the standard backdrop-filter blur.
 */
export function refract(
  el: HTMLElement | null,
  { edge = 18, strength = 40 }: { edge?: number; strength?: number } = {}
): () => void {
  if (!el) return () => {};
  if (!('userAgentData' in navigator)) return () => {};
  if (
    window.matchMedia(
      '(prefers-reduced-transparency: reduce), (prefers-contrast: more)'
    ).matches
  ) {
    return () => {};
  }

  const id = 'lg-' + Math.random().toString(36).slice(2, 8);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position:absolute;width:0;height:0;pointer-events:none';
  document.body.append(svg);

  const draw = () => {
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (!w || !h) return;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = ctx.createImageData(w, h);
    const r = Math.min(
      parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0,
      w / 2,
      h / 2
    );

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const px = x + 0.5 - w / 2;
        const py = y + 0.5 - h / 2;
        const qx = Math.abs(px) - (w / 2 - r);
        const qy = Math.abs(py) - (h / 2 - r);
        const ox = Math.max(qx, 0);
        const oy = Math.max(qy, 0);
        const len = Math.hypot(ox, oy);
        const depth = r - len - Math.min(Math.max(qx, qy), 0);
        const k = Math.max(0, 1 - depth / edge) ** 2;
        let nx = 0;
        let ny = 0;
        if (len > 0) {
          nx = ox / len;
          ny = oy / len;
        } else if (qx > qy) {
          nx = 1;
        } else {
          ny = 1;
        }
        const i = (y * w + x) * 4;
        img.data[i] = 128 - Math.sign(px) * nx * k * 127;
        img.data[i + 1] = 128 - Math.sign(py) * ny * k * 127;
        img.data[i + 2] = 128;
        img.data[i + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);
    svg.innerHTML = `<filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
      <feImage href="${canvas.toDataURL()}" x="0" y="0" width="${w}" height="${h}" result="map"/>
      <feDisplacementMap in="SourceGraphic" in2="map" scale="${strength}" xChannelSelector="R" yChannelSelector="G"/>
    </filter>`;
    el.style.setProperty('--lg-refraction', `url(#${id})`);
  };

  const ro = new ResizeObserver(draw);
  ro.observe(el);

  return () => {
    ro.disconnect();
    svg.remove();
    el.style.removeProperty('--lg-refraction');
  };
}
