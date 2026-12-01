import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';

import {
  access,
  rename as fsRename,
  mkdir,
  readFile,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';

import { basename, resolve } from 'node:path';

import { STORAGE_PUBLIC_PREFIX, STORAGE_ROOT } from './storage.constants.js';
import {
  generateFilename,
  normalizeStoragePath,
  sanitizeFilename,
  sanitizeFolder,
} from './storage.utils.js';

import {
  StorageCreateOptions,
  StorageFileInfoDto,
  StorageFileInput,
  StoredFileDto,
} from './upload.types.js';

@Injectable()
export class StorageService {
  private readonly rootPath = resolve(STORAGE_ROOT);

  /**
   * Convert a public storage path into a filesystem path.
   *
   * Example:
   * /uploads/profiles/avatar.jpg
   * -> <project-root>/uploads/profiles/avatar.jpg
   */
  private resolvePath(filePath: string): string {
    const relativePath = normalizeStoragePath(filePath);
    const absolutePath = resolve(this.rootPath, relativePath);

    if (
      absolutePath !== this.rootPath &&
      !absolutePath.startsWith(`${this.rootPath}/`) &&
      !absolutePath.startsWith(`${this.rootPath}\\`)
    ) {
      throw new BadRequestException('Invalid storage path');
    }

    return absolutePath;
  }

  /**
   * Ensure a folder exists inside uploads.
   */
  async ensureDirectory(folder: string): Promise<string> {
    const safeFolder = sanitizeFolder(folder);
    const absolutePath = resolve(this.rootPath, safeFolder);

    if (
      absolutePath !== this.rootPath &&
      !absolutePath.startsWith(`${this.rootPath}/`) &&
      !absolutePath.startsWith(`${this.rootPath}\\`)
    ) {
      throw new BadRequestException('Invalid storage folder');
    }

    await mkdir(absolutePath, { recursive: true });

    return absolutePath;
  }

  /**
   * Create and store a new file.
   * Filename is generated automatically unless explicitly provided.
   */
  async create(options: StorageCreateOptions): Promise<StoredFileDto> {
    const { folder, file, filename } = options;

    this.validateFile(file);

    const safeFolder = sanitizeFolder(folder);

    const targetFolder = await this.ensureDirectory(safeFolder);

    const targetFilename = filename
      ? sanitizeFilename(filename)
      : generateFilename(file.originalName);

    const absolutePath = resolve(targetFolder, targetFilename);

    if (
      !absolutePath.startsWith(`${targetFolder}/`) &&
      !absolutePath.startsWith(`${targetFolder}\\`)
    ) {
      throw new BadRequestException('Invalid filename');
    }

    try {
      await writeFile(absolutePath, file.buffer, {
        flag: 'wx',
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new BadRequestException('File already exists');
      }

      throw new InternalServerErrorException('Failed to create file');
    }

    return {
      filename: targetFilename,
      originalName: file.originalName,
      path: `${STORAGE_PUBLIC_PREFIX}/${safeFolder}/${targetFilename}`,
      folder: safeFolder,
      mimeType: file.mimeType,
      size: file.buffer.length,
    };
  }

  /**
   * Read file content as Buffer.
   */
  async read(filePath: string): Promise<Buffer> {
    const absolutePath = this.resolvePath(filePath);

    try {
      return await readFile(absolutePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new NotFoundException('File not found');
      }

      throw new InternalServerErrorException('Failed to read file');
    }
  }

  /**
   * Get file metadata.
   */
  async getInfo(filePath: string): Promise<StorageFileInfoDto> {
    const absolutePath = this.resolvePath(filePath);

    try {
      const fileStat = await stat(absolutePath);

      const relativePath = normalizeStoragePath(filePath);
      const folder = relativePath.includes('/')
        ? relativePath.substring(0, relativePath.lastIndexOf('/'))
        : '';

      return {
        filename: basename(absolutePath),
        path: filePath,
        folder,
        size: fileStat.size,
        createdAt: fileStat.birthtime,
        modifiedAt: fileStat.mtime,
        isFile: fileStat.isFile(),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new NotFoundException('File not found');
      }

      throw new InternalServerErrorException('Failed to get file information');
    }
  }

  /**
   * Replace the content of an existing file.
   * Filename and path remain unchanged.
   */
  async update(
    filePath: string,
    file: StorageFileInput,
  ): Promise<StoredFileDto> {
    this.validateFile(file);

    const absolutePath = this.resolvePath(filePath);

    try {
      await access(absolutePath);
    } catch {
      throw new NotFoundException('File not found');
    }

    try {
      await writeFile(absolutePath, file.buffer);
    } catch {
      throw new InternalServerErrorException('Failed to update file');
    }

    const relativePath = normalizeStoragePath(filePath);

    const folder = relativePath.includes('/')
      ? relativePath.substring(0, relativePath.lastIndexOf('/'))
      : '';

    return {
      filename: basename(absolutePath),
      originalName: file.originalName,
      path: filePath,
      folder,
      mimeType: file.mimeType,
      size: file.buffer.length,
    };
  }

  /**
   * Rename an existing file.
   */
  async rename(filePath: string, newFilename: string): Promise<StoredFileDto> {
    const safeFilename = sanitizeFilename(newFilename);

    const oldAbsolutePath = this.resolvePath(filePath);

    const relativePath = normalizeStoragePath(filePath);

    const folder = relativePath.includes('/')
      ? relativePath.substring(0, relativePath.lastIndexOf('/'))
      : '';

    const newAbsolutePath = resolve(this.rootPath, folder, safeFilename);

    if (
      !newAbsolutePath.startsWith(`${this.rootPath}/`) &&
      !newAbsolutePath.startsWith(`${this.rootPath}\\`)
    ) {
      throw new BadRequestException('Invalid filename');
    }

    try {
      const fileStat = await stat(oldAbsolutePath);

      await fsRename(oldAbsolutePath, newAbsolutePath);

      return {
        filename: safeFilename,
        originalName: safeFilename,
        path: `${STORAGE_PUBLIC_PREFIX}/${folder}/${safeFilename}`,
        folder,
        mimeType: 'application/octet-stream',
        size: fileStat.size,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new NotFoundException('File not found');
      }

      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new BadRequestException('Target filename already exists');
      }

      throw new InternalServerErrorException('Failed to rename file');
    }
  }

  /**
   * Delete an existing file.
   */
  async delete(filePath: string): Promise<void> {
    const absolutePath = this.resolvePath(filePath);

    try {
      await unlink(absolutePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new NotFoundException('File not found');
      }

      throw new InternalServerErrorException('Failed to delete file');
    }
  }

  /**
   * Check whether a file exists.
   */
  async exists(filePath: string): Promise<boolean> {
    const absolutePath = this.resolvePath(filePath);

    try {
      await access(absolutePath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Validate the file input.
   */
  private validateFile(file: StorageFileInput): void {
    if (!file) {
      throw new BadRequestException('File is required');
    }

    if (!file.buffer || !Buffer.isBuffer(file.buffer)) {
      throw new BadRequestException('Invalid file buffer');
    }

    if (!file.buffer.length) {
      throw new BadRequestException('File cannot be empty');
    }

    if (!file.originalName?.trim()) {
      throw new BadRequestException('Original filename is required');
    }

    if (!file.mimeType?.trim()) {
      throw new BadRequestException('MIME type is required');
    }
  }
}
