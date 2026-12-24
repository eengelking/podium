// What lies over the page (#1547): the console's modals and the notification list. Each takes the keys only while it is on top, so one over another cannot close
// the one underneath or leak a key to the page, and the class on <body> stays until the last of them has gone.

interface Layer {
  rank: number;
}

const layers: Layer[] = [];
const held = new Map<string, number>();

/** Adds a layer. A higher rank is over a lower one whenever it opened; among equals the latest is on top. */
export function pushLayer(rank = 0): { isTop: () => boolean; pop: () => void } {
  const layer: Layer = { rank };
  layers.push(layer);
  return {
    isTop: () => layers.reduce<Layer | null>((top, l) => (!top || l.rank >= top.rank ? l : top), null) === layer,
    pop: () => {
      const i = layers.indexOf(layer);
      if (i >= 0) layers.splice(i, 1);
    },
  };
}

/** Puts a class on <body> until the returned release, counted, so one layer closing does not remove another's. */
export function holdBodyClass(name: string): () => void {
  held.set(name, (held.get(name) ?? 0) + 1);
  document.body.classList.add(name);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (held.get(name) ?? 1) - 1;
    held.set(name, left);
    if (left <= 0) document.body.classList.remove(name);
  };
}
