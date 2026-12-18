import { Injectable } from '@nestjs/common';
import {
  BrandKitRepository,
  BrandKitInput,
} from '@gitroom/nestjs-libraries/database/prisma/brand-kit/brand-kit.repository';
import { BrandKit } from '@prisma/client';

export interface NormalizedBrandKit {
  colors: { primary: string; secondary: string; text: string };
  font: string;
  tone: string;
  logoPath: string | null;
  /** "How you write": the style every AI that writes copy follows. */
  style: string | null;
}

/** What Settings → "How you write" shows and edits. */
export interface WritingStyle {
  notes: string;
  samples: string[];
  fileName: string | null;
  /** Characters read from the file; its text stays on the server. */
  fileChars: number;
  style: string;
  updatedAt: Date | null;
}

@Injectable()
export class BrandKitService {
  constructor(private _brandKitRepository: BrandKitRepository) {}

  get(orgId: string) {
    return this._brandKitRepository.getByOrgId(orgId);
  }

  upsert(orgId: string, data: BrandKitInput) {
    return this._brandKitRepository.upsert(orgId, data);
  }

  /**
   * Loaded by AI generation pipeline — converts Prisma row to the shape
   * `OpenaiService.generatePostDesign` expects, or returns null if no kit set.
   */
  async getNormalized(orgId: string): Promise<NormalizedBrandKit | null> {
    const kit = await this._brandKitRepository.getByOrgId(orgId);
    if (!kit) return null;
    return BrandKitService.toNormalized(kit);
  }

  static toNormalized(kit: BrandKit): NormalizedBrandKit {
    return {
      colors: {
        primary: kit.primaryColor,
        secondary: kit.secondaryColor,
        text: kit.textColor,
      },
      font: kit.font,
      tone: kit.tone,
      logoPath: kit.logoPath,
      style: kit.style?.trim() || null,
    };
  }

  static toWritingStyle(kit: BrandKit | null): WritingStyle {
    return {
      notes: kit?.styleNotes ?? '',
      samples: kit?.styleSamples ?? [],
      fileName: kit?.styleFileName ?? null,
      fileChars: kit?.styleFileText?.length ?? 0,
      style: kit?.style ?? '',
      updatedAt: kit?.styleUpdatedAt ?? null,
    };
  }

  async getWritingStyle(orgId: string): Promise<WritingStyle> {
    return BrandKitService.toWritingStyle(await this._brandKitRepository.getByOrgId(orgId));
  }

  async updateWritingStyle(
    orgId: string,
    data: { notes?: string; samples?: string[]; style?: string }
  ): Promise<WritingStyle> {
    const kit = await this._brandKitRepository.upsert(orgId, {
      styleNotes: data.notes === undefined ? undefined : data.notes.trim() || null,
      styleSamples:
        data.samples === undefined
          ? undefined
          : data.samples.map((sample) => sample.trim()).filter(Boolean),
      style: data.style === undefined ? undefined : data.style.trim() || null,
      styleUpdatedAt: data.style === undefined ? undefined : new Date(),
    });
    return BrandKitService.toWritingStyle(kit);
  }

  async setWritingStyleFile(
    orgId: string,
    file: { name: string; text: string } | null
  ): Promise<WritingStyle> {
    const kit = await this._brandKitRepository.upsert(orgId, {
      styleFileName: file?.name ?? null,
      styleFileText: file?.text ?? null,
    });
    return BrandKitService.toWritingStyle(kit);
  }

  /** "Delete my style": everything the customer gave and what Postra made. */
  async deleteWritingStyle(orgId: string): Promise<WritingStyle> {
    const kit = await this._brandKitRepository.getByOrgId(orgId);
    if (!kit) return BrandKitService.toWritingStyle(null);
    return BrandKitService.toWritingStyle(
      await this._brandKitRepository.upsert(orgId, {
        styleNotes: null,
        styleSamples: [],
        styleFileName: null,
        styleFileText: null,
        style: null,
        styleUpdatedAt: null,
      })
    );
  }

  /** The material "Show me my style" reads. */
  async getWritingStyleMaterial(orgId: string) {
    const kit = await this._brandKitRepository.getByOrgId(orgId);
    return {
      notes: kit?.styleNotes ?? null,
      samples: kit?.styleSamples ?? [],
      fileText: kit?.styleFileText ?? null,
    };
  }
}
