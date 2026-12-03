# Storage

Reusable filesystem storage utility for the NestJS application.

Storage manages physical files inside the project's `uploads/` directory.

It is an infrastructure feature and does not own:

- Database records
- Business entities
- Authentication or authorization
- Upload HTTP endpoints
- Media tracking or audit logs

Feature modules are responsible for their own endpoints, database fields, and business logic.

## Directory Structure

```text
src/
  common/
    storage/
      storage.module.ts
      storage.service.ts
      storage.constants.ts
      storage.types.ts
      storage.utils.ts
      README.md

uploads/
  profiles/
  products/
  tickets/
  attachments/
```

## Responsibilities

StorageService provides:

- Create files
- Read files
- Get file information
- Replace file contents
- Rename files
- Delete files
- Check file existence
- Create directories
- Generate unique filenames
- Protect storage paths against path traversal

All managed files must be stored inside the `uploads/` directory.

## Public Storage Paths

Storage returns paths in this format:

```text
/uploads/{folder}/{filename}
```

Example:

```text
/uploads/profiles/550e8400-e29b-41d4-a716-446655440000.jpg
```

These paths can be stored in feature-specific database columns.

The feature module owns the database record. Storage owns the physical file.

---

## Usage

### 1. Inject StorageService

StorageModule is registered globally in AppModule.

```typescript
import { Injectable } from '@nestjs/common';
import { StorageService } from '../../common/storage/storage.service';

@Injectable()
export class MembersService {
  constructor(private readonly storageService: StorageService) {}
}
```

---

## 2. Create a file

```typescript
const storedFile = await this.storageService.create({
  folder: 'profiles',
  file: {
    buffer: file.buffer,
    originalName: file.originalname,
    mimeType: file.mimetype,
  },
});

console.log(storedFile);
```

Example result:

```json
{
  "filename": "550e8400-e29b-41d4-a716-446655440000.jpg",
  "originalName": "avatar.jpg",
  "path": "/uploads/profiles/550e8400-e29b-41d4-a716-446655440000.jpg",
  "folder": "profiles",
  "mimeType": "image/jpeg",
  "size": 245120
}
```

Store the returned `path` in your feature's database field.

---

## 3. Read a file

Returns a Buffer.

```typescript
const fileBuffer = await this.storageService.read(
  '/uploads/profiles/avatar.jpg',
);
```

You can use the Buffer to:

- Process an image
- Generate thumbnails
- Attach a file to an email
- Read document contents
- Return a file from an endpoint

---

## 4. Get file information

```typescript
const info = await this.storageService.getInfo('/uploads/profiles/avatar.jpg');
```

Returns:

```typescript
{
  filename: string;
  path: string;
  folder: string;
  size: number;
  createdAt: Date;
  modifiedAt: Date;
  isFile: boolean;
}
```

---

## 5. Update / replace file contents

The existing file path remains unchanged.

```typescript
const updatedFile = await this.storageService.update(
  '/uploads/profiles/avatar.jpg',
  {
    buffer: newFile.buffer,
    originalName: newFile.originalname,
    mimeType: newFile.mimetype,
  },
);
```

---

## 6. Rename a file

```typescript
const renamedFile = await this.storageService.rename(
  '/uploads/profiles/avatar.jpg',
  'new-avatar.jpg',
);
```

The returned `path` should replace the previous path in your feature database if you are storing the file path.

---

## 7. Delete a file

```typescript
await this.storageService.delete('/uploads/profiles/avatar.jpg');
```

Storage deletes the physical file only.

It does not delete any database records.

Your feature service must handle the related database changes.

---

## 8. Check whether a file exists

```typescript
const exists = await this.storageService.exists('/uploads/profiles/avatar.jpg');

if (exists) {
  // File exists
}
```

---

## 9. Ensure a folder exists

```typescript
await this.storageService.ensureDirectory('profiles');
```

Nested directories are supported:

```typescript
await this.storageService.ensureDirectory('products/gallery');
```

---

## Example: Members Profile Upload

### Controller

Multer's default memory storage is used to receive the file as a Buffer.

StorageService then writes the physical file.

```typescript
import {
  Controller,
  Post,
  Param,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';

import { FileInterceptor } from '@nestjs/platform-express';

import { MembersService } from './members.service';

@Controller('members')
export class MembersController {
  constructor(private readonly membersService: MembersService) {}

  @Post(':id/profile')
  @UseInterceptors(FileInterceptor('file'))
  uploadProfile(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.membersService.uploadProfile(id, file);
  }
}
```

## Service

```typescript
async uploadProfile(
  userId: string,
  file: Express.Multer.File,
) {
  const storedFile = await this.storageService.create({
    folder: 'profiles',
    file: {
      buffer: file.buffer,
      originalName: file.originalname,
      mimeType: file.mimetype,
    },
  });

  // Update the User.profile field with storedFile.path.
  // Database logic belongs to MembersService.

  return storedFile;
}
```

---

## Example: Replace Profile

```typescript
async replaceProfile(
  currentProfilePath: string,
  file: Express.Multer.File,
) {
  return this.storageService.update(
    currentProfilePath,
    {
      buffer: file.buffer,
      originalName: file.originalname,
      mimeType: file.mimetype,
    },
  );
}
```

---

## Example: Remove Profile

```typescript
async removeProfile(profilePath: string) {
  await this.storageService.delete(profilePath);

  // MembersService should update User.profile in the database.
}
```

---

## Important Rules

1. Only store files inside the `uploads/` directory.
2. Never accept an arbitrary filesystem path from the client.
3. Feature modules should use paths returned by StorageService.
4. Storage does not manage Prisma or database records.
5. Storage does not handle authorization.
6. Feature modules validate who can upload, update, or delete files.
7. Validate file type and size in the feature/controller layer.
8. Do not expose private files through public static serving.
9. When replacing a database file reference, update the database with the new returned path.
10. Handle database failure and file failure appropriately to avoid orphan files.
