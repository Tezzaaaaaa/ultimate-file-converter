// Keep one slide interactive. Its neighbours sit just outside the viewport so
// dragging and wrapping at either end work without copies of the links.
export function initCarousel(root) {
  const viewport = root.querySelector('[data-carousel-viewport]');
  const slides = [...viewport.querySelectorAll('.featured-slide')];
  const toggle = root.querySelector('[data-carousel-toggle]');
  const live = root.querySelector('[data-carousel-live]');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const wrap = index => (index + slides.length) % slides.length;
  let current = 0;
  let playing = !reduced.matches;
  let visible = false;
  let hovered = false;
  let timer;
  let drag;

  const dots = slides.map((slide, i) => {
    const name = slide.querySelector('h2').textContent;
    slide.setAttribute('aria-label', `${name}, ${i + 1} of ${slides.length}`);
    const button = document.createElement('button');
    button.type = 'button';
    button.title = name;
    button.setAttribute('aria-label', `Show ${name}`);
    button.addEventListener('click', () => move(i));
    root.querySelector('[data-carousel-pills]').append(button);
    return button;
  });

  function schedule() {
    clearTimeout(timer);
    toggle.hidden = reduced.matches;
    toggle.classList.toggle('is-paused', !playing);
    toggle.title = playing ? 'Pause automatic rotation' : 'Play automatic rotation';
    toggle.setAttribute('aria-label', toggle.title);
    if (playing && visible && !document.hidden && !drag && !hovered) {
      timer = setTimeout(() => move(current + 1, { automatic: true }), 10000);
    }
  }

  function placeSlides() {
    slides.forEach((slide, i) => {
      const slot = i === wrap(current - 1) ? -1 : wrap(i - current);
      slide.style.setProperty('--position', `${slot * 100}%`);
      slide.inert = i !== current;
      dots[i].setAttribute('aria-current', String(i === current));
    });
    root.dataset.tone = slides[current].dataset.tone;
  }

  function move(target, { automatic = false, offset = 0, snapBack = false } = {}) {
    if (drag) return;
    if (!automatic) playing = false;
    const direction = Math.sign(target - current);
    if (direction) {
      const from = slides[current];
      const to = slides[wrap(target)];
      const transferFocus = from.contains(document.activeElement);
      if (!snapBack) {
        current = wrap(target);
        placeSlides();
        if (transferFocus) to.querySelector('a').focus({ preventScroll: true });
        if (!automatic) live.textContent = to.getAttribute('aria-label');
      }
      if (!reduced.matches) {
        // Continue a swipe from its release point rather than restarting it.
        const end = snapBack ? 0 : -direction * 100;
        for (const slide of slides) slide.getAnimations().forEach(animation => animation.cancel());
        for (const [slide, start] of [[from, 0], [to, direction * 100]]) {
          slide.animate([
            { transform: `translateX(${start + offset}%)` },
            { transform: `translateX(${start + end}%)` }
          ], { duration: snapBack ? 220 : 420, easing: 'cubic-bezier(.2,.75,.25,1)' });
        }
      }
    }
    schedule();
  }

  root.querySelector('[data-carousel-prev]').addEventListener('click', () => move(current - 1));
  root.querySelector('[data-carousel-next]').addEventListener('click', () => move(current + 1));
  root.addEventListener('keydown', event => {
    const targets = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: slides.length - 1 };
    if (!(event.key in targets) || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    move(targets[event.key]);
  });

  // Treat the momentum events from one horizontal trackpad gesture as one
  // turn. Vertical scrolling and pinch-to-zoom still belong to the page.
  let wheelDistance = 0;
  let wheelEnd;
  viewport.addEventListener('wheel', event => {
    if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    event.preventDefault();
    clearTimeout(wheelEnd);
    wheelEnd = setTimeout(() => { wheelDistance = 0; }, 160);
    if (wheelDistance === null) return;
    wheelDistance += event.deltaX;
    if (Math.abs(wheelDistance) >= 40 || event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) {
      move(current + Math.sign(wheelDistance));
      wheelDistance = null;
    }
  }, { passive: false });

  // Vertical gestures belong to the page (touch-action: pan-y pinch-zoom).
  viewport.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, offset: 0 };
    event.target.setPointerCapture(event.pointerId);
    clearTimeout(timer);
  });
  viewport.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    const dx = event.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 7) return;
    drag.moved = true;
    drag.offset = Math.max(-100, Math.min(100, dx / viewport.clientWidth * 100));
    viewport.style.setProperty('--drag', `${drag.offset}%`);
  });
  function endDrag(event) {
    if (event.pointerId !== drag?.id) return;
    const { offset, moved } = drag;
    drag = null;
    viewport.style.removeProperty('--drag');
    if (!moved) return schedule();
    // A mouse release after dragging the slide must not open the tool.
    const blockClick = event => event.preventDefault();
    viewport.addEventListener('click', blockClick, { capture: true, once: true });
    setTimeout(() => viewport.removeEventListener('click', blockClick, true), 0);
    // Require a drag of 15% of the slide or 60px, whichever is smaller.
    const shortDrag = Math.abs(offset) < 15 && Math.abs(offset) * viewport.clientWidth / 100 < 60;
    move(current - Math.sign(offset), { offset, snapBack: event.type !== 'pointerup' || shortDrag });
  }
  viewport.addEventListener('pointerup', endDrag);
  viewport.addEventListener('pointercancel', endDrag);
  viewport.addEventListener('lostpointercapture', endDrag);

  toggle.addEventListener('click', () => {
    playing = !playing;
    hovered = false;
    schedule();
  });
  root.addEventListener('pointerenter', event => { hovered = event.pointerType === 'mouse'; schedule(); });
  root.addEventListener('pointerleave', () => { hovered = false; schedule(); });
  root.addEventListener('focusin', event => {
    if (event.target !== toggle) playing = false;
    schedule();
  });
  document.addEventListener('visibilitychange', schedule);
  reduced.addEventListener('change', () => { playing = false; schedule(); });
  new IntersectionObserver(([entry]) => {
    visible = entry.intersectionRatio >= 0.5;
    schedule();
  }, { threshold: 0.5 }).observe(root);
  placeSlides();
  schedule();
}
