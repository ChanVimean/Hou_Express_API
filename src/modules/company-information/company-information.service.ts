import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';

import { StorageService } from '../../common/assets/storage.service.js';
import { PrismaService } from '../../database/prisma.service.js';
import { CompanyInformation, Prisma } from '../../generated/prisma/client.js';
import { PutCompanyInformationDto } from './dto/put-company-information.dto.js';

const COMPANY_ID = 1;
const LOGO_FOLDER = 'company-information';
const MAX_LOGO_SIZE = 5 * 1024 * 1024;
const MAX_LOGO_PIXELS = 16_000_000;
const MAX_LOGO_DIMENSION = 1024;

@Injectable()
export class CompanyInformationService {
  private readonly logger = new Logger(CompanyInformationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
  ) {}

  // ===================== GET COMPANY INFORMATION =====================

  async findOne() {
    const company = await this.prisma.companyInformation.findUnique({
      where: { id: COMPANY_ID },
    });

    if (!company) {
      throw new NotFoundException(
        'Company information has not been configured',
      );
    }

    return {
      success: true,
      message: 'Company information retrieved successfully',
      data: this.formatResponse(company),
    };
  }

  // ===================== SAVE COMPANY INFORMATION =====================

  async save(dto: PutCompanyInformationDto, logo?: Express.Multer.File) {
    if (logo && dto.removeLogo) {
      throw new BadRequestException(
        'Cannot upload and remove a logo at the same time',
      );
    }

    const existing = await this.prisma.companyInformation.findUnique({
      where: { id: COMPANY_ID },
      select: {
        logoPath: true,
      },
    });

    const oldLogoPath = existing?.logoPath ?? null;
    let newLogoPath: string | null = null;

    const data = {
      nameKm: dto.nameKm,
      nameEn: dto.nameEn,
      email: dto.email,
      phone: dto.phone,
      contactPersonName: dto.contactPersonName ?? null,
      contactPersonPhone: dto.contactPersonPhone ?? null,
      addressKm: dto.addressKm,
      addressLatin: dto.addressLatin,
    };

    if (logo) {
      newLogoPath = await this.uploadLogo(logo);
    }

    let company: CompanyInformation;

    try {
      if (!logo && !dto.removeLogo) {
        // Save text fields without changing the existing logo.
        company = await this.prisma.companyInformation.upsert({
          where: { id: COMPANY_ID },
          create: {
            id: COMPANY_ID,
            ...data,
          },
          update: data,
        });
      } else if (existing) {
        // Replace or remove logo only if it has not changed.
        company = await this.prisma.companyInformation.update({
          where: {
            id: COMPANY_ID,
            logoPath: oldLogoPath,
          },
          data: {
            ...data,
            logoPath: newLogoPath,
          },
        });
      } else {
        // First save with an optional logo.
        company = await this.prisma.companyInformation.create({
          data: {
            id: COMPANY_ID,
            ...data,
            logoPath: newLogoPath,
          },
        });
      }
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002' || error.code === 'P2025') {
          if (newLogoPath) {
            await this.cleanupLogo(newLogoPath);
          }

          throw new ConflictException(
            'Company information has changed. Please refresh and try again.',
          );
        }
      }

      // Confirm the new file is unreferenced before removing it.
      if (newLogoPath) {
        await this.cleanupUnreferencedLogo(newLogoPath);
      }

      throw error;
    }

    // Remove the previous logo only after database success.
    if (oldLogoPath && oldLogoPath !== company.logoPath) {
      await this.cleanupLogo(oldLogoPath);
    }

    return {
      success: true,
      message: 'Company information saved successfully',
      data: this.formatResponse(company),
    };
  }

  // ===================== LOGO PROCESSING =====================

  private async uploadLogo(file: Express.Multer.File): Promise<string> {
    if (!file.buffer?.length) {
      throw new BadRequestException('Logo file is empty');
    }

    if (file.buffer.length > MAX_LOGO_SIZE) {
      throw new BadRequestException('Logo must not exceed 5 MB');
    }

    const allowedTypes = new Map([
      ['image/jpeg', 'jpeg'],
      ['image/png', 'png'],
      ['image/webp', 'webp'],
    ]);

    const expectedFormat = allowedTypes.get(file.mimetype);

    if (!expectedFormat) {
      throw new BadRequestException(
        'Only JPEG, PNG and WebP images are supported',
      );
    }

    let optimizedBuffer: Buffer;

    try {
      const image = sharp(file.buffer, {
        limitInputPixels: MAX_LOGO_PIXELS,
        failOn: 'error',
      });

      const metadata = await image.metadata();

      if (
        !metadata.width ||
        !metadata.height ||
        metadata.format !== expectedFormat
      ) {
        throw new BadRequestException('Invalid logo image format');
      }

      if ((metadata.pages ?? 1) > 1) {
        throw new BadRequestException('Animated logos are not supported');
      }

      optimizedBuffer = await image
        .rotate()
        .resize({
          width: MAX_LOGO_DIMENSION,
          height: MAX_LOGO_DIMENSION,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 90 })
        .toBuffer();
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }

      throw new BadRequestException(
        'Invalid, corrupted or oversized logo image',
      );
    }

    const filename = `${randomUUID()}.webp`;

    const storedFile = await this.storageService.create({
      folder: LOGO_FOLDER,
      filename,
      file: {
        originalName: filename,
        mimeType: 'image/webp',
        buffer: optimizedBuffer,
      },
    });

    return storedFile.path;
  }

  // ===================== LOGO CLEANUP =====================

  private async cleanupLogo(path: string): Promise<void> {
    try {
      await this.storageService.delete(path);
    } catch (error) {
      if (error instanceof NotFoundException) {
        return;
      }

      this.logger.warn(`Failed to remove company logo: ${path}`);
    }
  }

  private async cleanupUnreferencedLogo(path: string): Promise<void> {
    try {
      const company = await this.prisma.companyInformation.findUnique({
        where: { id: COMPANY_ID },
        select: { logoPath: true },
      });

      if (company?.logoPath !== path) {
        await this.cleanupLogo(path);
      }
    } catch {
      this.logger.warn(`Unable to verify company logo cleanup: ${path}`);
    }
  }

  // ===================== RESPONSE =====================

  private formatResponse(company: CompanyInformation) {
    const { logoPath, ...data } = company;

    return {
      ...data,
      logoUrl: logoPath,
    };
  }
}
