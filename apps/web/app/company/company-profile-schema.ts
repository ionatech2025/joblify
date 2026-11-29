import { z } from 'zod';
import type { UserType } from '@prisma/client';
import { optionalPhone } from '@/lib/validation/phone';

// Shared by the create (/employer-setup) and edit (/company/settings) forms and
// the company Server Actions. Plain module (no 'use server'/'use client') so it
// is safe to import on both sides.

export const INDUSTRY_OPTIONS = [
  'TECHNOLOGY',
  'HOSPITALITY',
  'EDUCATION',
  'AGRICULTURE',
  'FINANCE',
  'MANUFACTURING',
  'CONSTRUCTION',
  'HEALTHCARE',
  'RETAIL',
  'TRANSPORTATION',
  'ENERGY',
  'MEDIA',
  'GOVERNMENT',
  'NONPROFIT',
  'OTHER',
] as const;

export const SIZE_VALUES = [
  'SIZE_1_10',
  'SIZE_11_50',
  'SIZE_51_200',
  'SIZE_201_500',
  'SIZE_501_1000',
  'SIZE_1001_PLUS',
] as const;

export const SIZE_LABELS: Record<(typeof SIZE_VALUES)[number], string> = {
  SIZE_1_10: '1–10',
  SIZE_11_50: '11–50',
  SIZE_51_200: '51–200',
  SIZE_201_500: '201–500',
  SIZE_501_1000: '501–1,000',
  SIZE_1001_PLUS: '1,001+',
};

// zod's .url() accepts javascript:, data: and ftp: links. Every stored company
// URL may end up in an href, so only http(s) is allowed.
const httpUrl = (message: string) =>
  z
    .string()
    .trim()
    .url(message)
    .regex(/^https?:\/\//i, 'Use an address that starts with http:// or https://')
    .max(200)
    .optional()
    .or(z.literal(''));

export const CompanyProfileSchema = z.object({
  companyName: z.string().trim().min(2, 'Company name must be at least 2 characters').max(140),
  industry: z.enum(INDUSTRY_OPTIONS, {
    errorMap: () => ({ message: 'Please select a valid industry' }),
  }),
  companySize: z.enum(SIZE_VALUES, {
    errorMap: () => ({ message: 'Please select a valid company size' }),
  }),
  description: z.string().trim().min(20, 'Description must be at least 20 characters').max(4000),
  contactPersonName: z.string().trim().max(100).optional().or(z.literal('')),
  contactPersonPosition: z.string().trim().max(100).optional().or(z.literal('')),
  phone: optionalPhone,
  address: z.string().trim().max(255).optional().or(z.literal('')),
  // .url() alone accepts any scheme, javascript: included, and this renders as a link.
  website: httpUrl('Invalid website URL'),
  linkedin: httpUrl('Invalid LinkedIn URL'),
  logoUrl: z.string().trim().url('Invalid logo URL').optional().or(z.literal('')),
});

export type CompanyProfileInput = z.infer<typeof CompanyProfileSchema>;

// A verified company's name and website are locked (the badge vouches for
// them), so its edits leave them out rather than re-validating imported values.
export const VerifiedCompanyEditSchema = CompanyProfileSchema.omit({
  companyName: true,
  website: true,
});

export type VerifiedCompanyEditInput = z.infer<typeof VerifiedCompanyEditSchema>;

/**
 * Why this account may not create a company, or null when it may. Creating one
 * switches the account to COMPANY for good, so an admin would lose the console
 * and a jobseeker with a profile would lose their applications page.
 */
export function companySetupRefusal(
  userType: UserType,
  hasJobSeekerProfile: boolean,
): string | null {
  if (userType === 'ADMIN') {
    return 'Admin accounts cannot set up a company. To hire on Joblify, sign up with a separate account.';
  }
  if (userType === 'JOB_SEEKER' && hasJobSeekerProfile) {
    return 'This is your jobseeker account, with your profile and applications. To hire on Joblify, sign up with a separate account so they stay yours.';
  }
  return null;
}
