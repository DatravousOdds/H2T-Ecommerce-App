const motion = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');

export function enableCategoryTilt(carousel) {
  let matrices;
  for (const link of carousel.querySelectorAll('.category-wrapper a')) {
    const disc = link.querySelector('.category');
    const product = disc.querySelector('img');
    let frame;
    let pointer;

    function reset() {
      pointer = null;
      cancelAnimationFrame(frame);
      frame = 0;
      disc.style.removeProperty('--tilt');
      product.style.removeProperty('translate');
    }

    function tilt(event) {
      if (!pointer || (event && event.pointerId !== pointer.pointerId)) return;
      if (event) pointer = event;
      if (!matrices || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        // The link can move under the pointer during scrolling or layout shifts.
        const bounds = link.getBoundingClientRect();
        if (!bounds.width) return;
        // Use the square disc as the range, even over the label below it.
        const x = Math.max(0, Math.min(1, (pointer.clientX - bounds.left) / bounds.width)) - 0.5;
        const y = Math.max(0, Math.min(1, (pointer.clientY - bounds.top) / bounds.width)) - 0.5;
        const [pitch, yaw] = matrices;
        pitch.makeRotationX(0.12 - y * 0.46).multiply(yaw.makeRotationY(x * 0.56 - 0.16));
        disc.style.setProperty('--tilt', `matrix3d(${pitch.elements.join(',')})`);
        // Let the product drift up to 5% of the disc width from center.
        const travel = bounds.width * 0.1;
        product.style.translate = `${x * travel}px ${y * travel}px`;
      });
    }

    link.addEventListener('pointerenter', async event => {
      if (!motion.matches || event.pointerType === 'touch') return;
      pointer = event;
      if (!matrices) {
        try {
          const { Matrix4 } = await import('../vendor/three-matrix.min.js');
          matrices = [new Matrix4(), new Matrix4()];
        } catch {
          // The CSS lift still works if the optional module is unavailable.
          return;
        }
      }
      tilt();
    });
    link.addEventListener('pointermove', tilt);
    link.addEventListener('pointerleave', reset);
    link.addEventListener('pointercancel', reset);
    motion.addEventListener('change', reset);
  }
}
