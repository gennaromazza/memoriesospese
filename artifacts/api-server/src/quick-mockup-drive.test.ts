import { describe, expect, it } from 'vitest';
import { parseDriveFolderId } from './quick-mockup-drive.js';

describe('parseDriveFolderId', () => {
  it('accepts a raw ID and common Drive folder links', () => {
    expect(parseDriveFolderId('folder_12345')).toBe('folder_12345');
    expect(parseDriveFolderId('https://drive.google.com/drive/folders/folder_12345?usp=sharing')).toBe('folder_12345');
    expect(parseDriveFolderId('https://drive.google.com/drive/u/0/folders/folder_12345')).toBe('folder_12345');
    expect(parseDriveFolderId('https://drive.google.com/folderview?id=folder_12345')).toBe('folder_12345');
  });

  it('rejects file links, unrelated hosts, malformed IDs, and oversized input', () => {
    expect(parseDriveFolderId('https://drive.google.com/file/d/file_12345/view')).toBeNull();
    expect(parseDriveFolderId('https://example.com/drive/folders/folder_12345')).toBeNull();
    expect(parseDriveFolderId('folder id with spaces')).toBeNull();
    expect(parseDriveFolderId('x'.repeat(2049))).toBeNull();
    expect(parseDriveFolderId(null)).toBeNull();
  });
});
