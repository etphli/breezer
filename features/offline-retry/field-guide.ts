// Original artwork for Breezer. All coordinates are local to the illustration.
const scenes = ['Glasswater Bay', 'Juniper Pass', 'Ember Canyon', 'Moonflower Marsh'];
const markings = ['a spotted wing', 'a striped wing', 'a plain wing'];

function describeBird(id: number): string {
  return [id < 6 ? 'Facing left' : 'Facing right',
          id % 6 < 3 ? 'a crest' : 'no crest', markings[id % 3]].join(', ');
}

function illustration(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(2, 2);

  function fill(color: string, path: string) {
    ctx.fillStyle = color;
    ctx.fill(new Path2D(path));
  }

  function oval(color: string, x: number, y: number, rx: number, ry: number) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI);
    ctx.fill();
  }

  return {canvas, ctx, fill, oval};
}

function bird(id: number) {
  const {canvas, ctx, fill, oval} = illustration(80, 80);
  const ink = '#132d46';
  const pearl = '#fff6d9';
  const coral = '#f9764e';
  if (id < 6) {
    ctx.translate(80, 0);
    ctx.scale(-1, 1);
  }
  fill(ink, 'M30 46L1 57L14 60L6 67L37 56Z M34 55h4v13h-4z M45 55h4v13h-4z');
  oval(ink, 38, 68, 25, 3);
  oval(pearl, 41, 43, 23, 21);
  oval(coral, 48, 41, 16, 17);
  fill('#ffc151', 'M60 26L78 32L60 37Z');
  if (id % 6 < 3) {
    fill(ink, 'M46 24Q32 15 31 3Q44 4 50 16L49 2Q62 9 56 23Z');
  }
  oval(ink, 50, 29, 16, 15);
  oval(pearl, 54, 28, 7, 7);
  oval(ink, 56, 28, 4, 4);
  oval(pearl, 57, 26, 1.5, 1.5);
  fill(ink, 'M47 46Q42 27 22 38L10 49Q31 65 47 46Z');
  if (id % 3 === 0) {
    oval(pearl, 24, 47, 4, 4);
    oval(pearl, 36, 44, 4, 4);
  } else if (id % 3 === 1) {
    fill(pearl, 'M18 48L39 38L42 44L21 54Z');
  }
  return canvas;
}

function landscape(scene: number, dark: boolean) {
  const {canvas, ctx, fill, oval} = illustration(720, 360);
  const sky = ctx.createLinearGradient(0, 0, 0, 300);
  sky.addColorStop(0, dark ? '#20294f' :
      ['#6ec5dc', '#8faff0', '#ed8678', '#9d96df'][scene]!);
  sky.addColorStop(1, dark ? '#90648c' : '#ffedb4');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 720, 360);
  const sun = dark ? '#fff3ce' : '#ffdf85';
  const far = dark ? '#524c80' : '#8797bd';
  const pine = dark ? '#223356' : '#287576';
  const near = dark ? '#122340' : '#164e60';
  const water = dark ? '#344e7b' : '#59afbb';
  const rock = dark ? '#834969' : '#d66a4f';
  const glow = dark ? '#bd7382' : '#ffa565';
  const x = [532, 190, 390, 285][scene]!;
  oval(sun, x, 86, 53, 53);
  for (let i = 0; i < 33; i++) {
    oval(dark ? '#ffffffac' : '#ffffff40', i * 137 % 720, i * 47 % 140,
         dark ? 1.4 : 12 + i, 1.5);
  }

  if (scene === 0) {
    fill(far, 'M0 80L113 112L148 169L266 193L349 226H0Z');
    fill(water, 'M0 198H720V360H0Z');
    fill(pine, 'M720 125Q654 123 609 206L449 230H720Z');
    fill('#fff5d6', 'M565 209L578 90H606L619 209Z');
    fill(rock, 'M569 105V82L592 63L615 82V105Z M575 127H610L613 155H572Z');
    fill(sun, 'M580 85H604V99H580Z');
    fill(near, 'M397 243L491 211L607 188L720 204V249Z');
  } else if (scene === 1) {
    fill(far, 'M0 170L164 46L332 206L493 18L720 209V360H0Z');
    fill('#fff4df', 'M84 106L164 46L239 118L166 89L137 110L137 85Z M400 127L493 18L608 115L512 74L490 111L470 73Z');
    fill(pine, 'M0 149Q321 352 720 147V360H0Z');
    for (let i = 0; i < 29; i++) {
      const base = 179 + Math.sin(i / 9) * 101;
      const h = 52 + i * 37 % 80;
      fill(near, 'M' + i * 26 + ' ' + (base - h) + 'l30 ' + h + 'h-60Z');
    }
  } else if (scene === 2) {
    fill(rock, 'M0 48H165L176 133H226L248 238H472L498 112H590L608 66H720V360H0Z');
    fill(glow, 'M165 48L108 65L90 166H171L191 237H248L226 133H176Z M498 112L472 238H540L565 116Z');
    fill('#833f55', 'M0 133L98 145L120 245L490 279L720 159V360H0Z');
    fill(water, 'M310 238Q625 270 276 300L525 360H185Q109 297 367 280Q468 261 310 238');
  } else {
    fill(far, 'M0 90Q160 251 360 162T720 128V360H0Z');
    fill(water, 'M0 188H720V360H0Z');
    for (let i = 0; i < 17; i++) {
      const cx = i * 137 % 720;
      const cy = 210 + i * 43 % 148;
      oval(pine, cx, cy, 45, 9);
      oval('#ef9fb5', cx, cy - 10, 16, 8);
      oval('#ffe2cc', cx, cy - 16, 6, 13);
    }
  }
  if (scene === 0 || scene === 3) {
    for (let i = 0; i < 42; i++) {
      oval('#ffffff80', i * 151 % 720, 246 + i * 37 % 110, i % 22 + 6, 1);
    }
  }
  for (let i = 0; i < 39; i++) {
    const cx = i * 19;
    const edge = Math.abs(cx - 360) / 360;
    const cy = 376 - edge * edge * 86 - i * 23 % 34;
    oval(i % 2 ? near : pine, cx, cy, 34, 47);
    oval(sun, cx, cy - 32, 4, 5);
  }
  return canvas;
}

export function mountFieldGuide(host: HTMLElement) {
  if (host.childElementCount) {
    return;
  }
  const theme = matchMedia('(prefers-color-scheme: dark)');
  const heading = document.createElement('h2');
  const clue = document.createElement('div');
  const board = document.createElement('div');
  board.className = 'bird-habitat';
  board.setAttribute('role', 'group');
  board.setAttribute('aria-label', 'Birds');
  const message = document.createElement('div');
  message.setAttribute('role', 'status');
  const next = document.createElement('button');
  next.className = 'blue-button text-button';
  host.append(heading, clue, board, message, next);
  let scene = 0;
  let target = Math.floor(Math.random() * 12);

  function draw(focus: boolean) {
    const flock = Array.from({length: 12}, (_, i) => i);
    for (let i = flock.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [flock[i], flock[j]] = [flock[j]!, flock[i]!];
    }
    target = (target + 1 + Math.floor(Math.random() * 11)) % 12;
    heading.textContent = scenes[scene] + ' · ' + (scene + 1) + ' of 4';
    clue.replaceChildren(bird(target), 'Find this bird. ' + describeBird(target) + '.');
    message.textContent = '';
    next.hidden = true;
    const backdrop = landscape(scene, theme.matches);
    board.replaceChildren(backdrop);
    for (let row = 0; row < 3; row++) {
      const wire = document.createElement('div');
      wire.style.top = (26 + row * 31) + '%';
      board.append(wire);
    }
    flock.forEach((id, index) => {
      const spot = document.createElement('button');
      spot.setAttribute('aria-label', describeBird(id));
      spot.style.left = (12 + index % 4 * 25 + Math.random() * 6 - 3) + '%';
      spot.style.top = (26 + Math.floor(index / 4) * 31) + '%';
      spot.append(bird(id));
      spot.onclick = () => {
        if (!next.hidden || spot.hasAttribute('aria-disabled')) {
          return;
        }
        spot.setAttribute('aria-disabled', 'true');
        if (id !== target) {
          spot.className = 'miss';
          message.textContent = describeBird(id) + '. Keep looking.';
          return;
        }
        spot.className = 'found';
        for (const button of board.querySelectorAll('button')) {
          button.disabled = true;
        }
        const last = scene === scenes.length - 1;
        message.textContent = last ? 'You found all four birds!' : 'Found it!';
        next.textContent = last ? 'Play again' : 'Next scene';
        next.hidden = false;
        next.focus();
      };
      board.append(spot);
    });
    if (focus) {
      heading.focus();
    }
  }

  clue.id = 'field-guide-clue';
  heading.setAttribute('aria-describedby', clue.id);
  heading.tabIndex = -1;
  next.onclick = () => {
    scene = (scene + 1) % scenes.length;
    draw(true);
  };
  theme.onchange = () => {
    board.firstElementChild!.replaceWith(landscape(scene, theme.matches));
  };
  draw(false);
}
