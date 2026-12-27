/** Whether the file at this path or URL has the extension; a query string or a fragment does not count. */
export const hasExtension = (
  path: string | undefined | null,
  extension: string
): boolean => {
  if (!path) {
    return false;
  }
  const ext = extension.startsWith('.') ? extension : `.${extension}`;
  return path.split(/[?#]/)[0].toLowerCase().endsWith(ext.toLowerCase());
};
