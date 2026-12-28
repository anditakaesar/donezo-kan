// Lightweight FigCraft DSL helpers emitting validated node.create trees & CLI commands

export const SHADOWS = {
  card: [{ type: 'dropShadow', color: '#091E4218', offset: [0, 1], radius: 3, spread: 0 }],
  cardDrag: [{ type: 'dropShadow', color: '#091E4238', offset: [0, 10], radius: 20, spread: 0 }],
  modal: [{ type: 'dropShadow', color: '#091E4240', offset: [0, 16], radius: 36, spread: 0 }],
  popover: [{ type: 'dropShadow', color: '#091E4229', offset: [0, 8], radius: 20, spread: 0 }],
};

export function frame(name, x, y, width, height, props = {}, children = []) {
  return {
    type: 'frame',
    name,
    x,
    y,
    width,
    height,
    props: {
      clip: true,
      ...props,
    },
    ...(children.length > 0 ? { children } : {}),
  };
}

export function groupFrame(name, x, y, width, height, children = [], props = {}) {
  return {
    type: 'frame',
    name,
    x,
    y,
    width,
    height,
    props: {
      fill: 'none',
      clip: false,
      ...props,
    },
    ...(children.length > 0 ? { children } : {}),
  };
}

export function rect(name, x, y, width, height, props = {}) {
  return {
    type: 'rectangle',
    name,
    x,
    y,
    width,
    height,
    props,
  };
}

export function ellipse(name, x, y, width, height, props = {}) {
  return {
    type: 'ellipse',
    name,
    x,
    y,
    width,
    height,
    props,
  };
}

export function line(name, x, y, width, props = {}) {
  return {
    type: 'line',
    name,
    x,
    y,
    width,
    props,
  };
}

export function text(name, x, y, characters, typeStyle, props = {}) {
  const { fontFamily, fontSize, lineHeight, fontWeight } = typeStyle;
  return {
    type: 'text',
    name,
    x,
    y,
    characters,
    props: {
      fontFamily,
      fontSize,
      lineHeight,
      fontWeight,
      textAutoResize: 'widthAndHeight',
      ...props,
    },
  };
}

export function cmd(command, params) {
  return { command, params };
}

export function buildPageCommands(pages) {
  const commands = [];
  pages.forEach((page, idx) => {
    if (idx === 0) {
      commands.push(cmd('page.rename', { name: page.name }));
    } else {
      commands.push(cmd('page.add', { name: page.name }));
    }
    if (page.background) {
      commands.push(cmd('page.setBackground', { color: page.background }));
    }
    for (const rootFrame of page.frames) {
      commands.push(cmd('node.create', { ...rootFrame, select: false }));
    }
  });
  // Return to first page as opening page
  commands.push(cmd('page.select', { index: 0 }));
  return commands;
}
