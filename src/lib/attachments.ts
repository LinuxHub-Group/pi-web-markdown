// Only the generated relative path enters Markdown. Blob URLs are preview-only;
// the untrusted MIME hint is checked against the bytes by the file service.
export interface DraftAsset {
  name: string;
  blob: Blob;
}

const formats = new Map([
  ["image/png", "png"], ["image/jpeg", "jpg"], ["image/gif", "gif"],
  ["image/webp", "webp"], ["application/pdf", "pdf"],
]);
const maxBytes = 16 * 1024 * 1024;

// A copied spreadsheet can provide both cells and an image of those cells.
// Preserve M1's structured text handling; never fetch a clipboard HTML URL.
export function clipboardAssets(data: Pick<DataTransfer, "files" | "getData">): File[] {
  try {
    if (!data.files.length) return [];
    if (["text/markdown", "text/x-markdown", "text/tab-separated-values", "text/plain"].some(t => data.getData(t))) return [];
    if (/<table\b/i.test(data.getData("text/html"))) return [];
    return Array.from(data.files);
  } catch { return []; }
}

export function prepareAssets(files: File[], pending: DraftAsset[] = []) {
  if (!files.length || pending.length + files.length > 32) throw new RangeError();
  let bytes = pending.reduce((total, asset) => total + asset.blob.size, 0);
  const links: string[] = [];
  const added = files.map(file => {
    bytes += file.size;
    if (!file.size || bytes > maxBytes) throw new RangeError();
    const ext = formats.get(file.type);
    if (!ext) throw new TypeError();
    const name = `${crypto.randomUUID()}.${ext}`;
    const caption = file.name.replace(/[\x00-\x1f]/g, ' ').replace(/[\\[\]`*_<>&~$]/g, '\\$&');
    links.push(`${ext === 'pdf' ? '' : '!'}[${caption}](assets/${name})`);
    return { name, blob: file.slice(0, file.size, file.type) };
  });
  return { text: links.join('\n\n'), assets: [...pending, ...added] };
}

// Keep undone attachments in the open tab for native redo, never write them
// to disk or include them in recovery snapshots after the link is removed.
export function referencedAssets(text: string, assets?: DraftAsset[]): DraftAsset[] {
  if (!assets?.length) return [];
  // Reject partial names and external destinations just like the service.
  const names = new Set<string>();
  const pattern = /(?:^|[(< \t\n"'])(?:\.\/)?assets\/([\w.-]+)(?=$|[)> \t\r\n"'#?])/g;
  for (const match of text.matchAll(pattern)) names.add(match[1]);
  return assets.filter(asset => names.has(asset.name));
}

async function encodeAsset({ name, blob }: DraftAsset) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parts: string[] = [];
  // Multiple of three, so only the final chunk can contain padding.
  for (let i = 0; i < bytes.length; i += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  }
  return { name, data: parts.join('') };
}

export async function assetPayload(text: string, assets?: DraftAsset[]) {
  const referenced = referencedAssets(text, assets);
  return referenced.length ? { assets: await Promise.all(referenced.map(encodeAsset)) } : {};
}
