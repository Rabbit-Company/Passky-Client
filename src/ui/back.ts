const layers: (() => void)[] = [];

export function backLayer(close: () => void): () => void {
  layers.push(close);
  return () => {
    const index = layers.lastIndexOf(close);
    if (index >= 0) layers.splice(index, 1);
  };
}

export function closeTopLayer(): boolean {
  const close = layers.pop();
  close?.();
  return close !== undefined;
}

export function clearBackLayers(): void {
  layers.length = 0;
}
