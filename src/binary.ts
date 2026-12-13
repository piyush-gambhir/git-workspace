import path from "node:path";

const BINARY_EXTENSIONS = new Set([
  // Documents & ebooks
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
  ".odt",
  ".ods",
  ".odp",
  ".epub",
  // Images (SVG is intentionally excluded as text)
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".bmp",
  ".ico",
  ".icns",
  ".tiff",
  ".tif",
  ".heic",
  ".heif",
  ".psd",
  // Video & audio
  ".mp4",
  ".mov",
  ".webm",
  ".avi",
  ".mkv",
  ".mp3",
  ".wav",
  ".ogg",
  ".flac",
  ".m4a",
  // Fonts
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  // Archives & binaries
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".sqlite",
  ".sqlite3",
  ".db",
  ".wasm",
  ".dmg",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
]);

/**
 * Git detects binary files only by checking for NUL bytes in the first 8 KB, so PDFs or images
 * with text-like headers can produce noisy line counts. SVG stays treated as text.
 */
export function isBinaryFormat(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  if (!ext || ext === ".svg") return false;
  return BINARY_EXTENSIONS.has(ext);
}
