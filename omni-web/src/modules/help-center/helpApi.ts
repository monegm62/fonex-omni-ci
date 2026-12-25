import { useAuthStore } from '@/stores/auth.store';

export type HelpLanguage = 'en' | 'ar';

export interface HelpSummary {
  id: number;
  title: string;
  language: HelpLanguage;
  audience: 'internal' | 'public';
  status: 'draft' | 'published';
  category_id: number | null;
  category: string | null;
  updated_at: string;
  public_path: string | null;
}

export interface HelpArticle extends HelpSummary {
  body_html: string;
  body_text: string;
  author: string | null;
  updated_by: string | null;
  translations: { id: number; language: HelpLanguage; title: string }[];
}

export interface HelpCategory {
  id: number;
  name: string;
  name_ar: string;
  position: number;
}

export interface HelpVersion {
  id: number;
  title: string;
  body_html: string;
  at: string;
  by: string | null;
}

export interface HelpCenterSettings {
  enabled: boolean;
  slug: string | null;
  title: string | null;
  public_path: string | null;
}

export interface HelpReports {
  articles: { id: number; title: string; views: number; helpful: number; not_helpful: number }[];
  searches: { query: string; source: 'public' | 'agent'; hits: number }[];
  comments: { article_id: number; helpful: boolean; comment: string; at: string }[];
}

const AI_BASE = (import.meta.env.VITE_AI_BASE_URL ?? '/ai/v1').replace(/\/+$/, '');

function core<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const init: RequestInit = { method };
  if (body !== undefined) init.body = body instanceof FormData ? body : JSON.stringify(body);
  return useAuthStore.getState().api.request<T>(path, init);
}

export const helpApi = {
  list: (params: Record<string, string>) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value)).toString();
    return core<{ articles: HelpSummary[]; meta: { total: number; page: number; per_page: number } }>(
      `/help-articles${query ? `?${query}` : ''}`,
    );
  },
  show: (id: number) => core<{ article: HelpArticle }>(`/help-articles/${id}`),
  save: (id: number | null, body: Record<string, unknown>) =>
    core<{ article: HelpArticle }>(id ? `/help-articles/${id}` : '/help-articles', id ? 'PATCH' : 'POST', body),
  remove: (id: number) => core<void>(`/help-articles/${id}`, 'DELETE'),
  versions: (id: number) => core<{ versions: HelpVersion[] }>(`/help-articles/${id}/versions`),
  restore: (id: number, versionId: number) =>
    core<{ article: HelpArticle }>(`/help-articles/${id}/versions/${versionId}/restore`, 'POST'),
  uploadImage: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return core<{ url: string }>('/help-articles/images', 'POST', form);
  },
  fromFaq: (faqId: number) => core<{ article: HelpArticle }>('/help-articles/from-faq', 'POST', { faq_id: faqId }),
  categories: () => core<{ categories: HelpCategory[] }>('/help-categories'),
  saveCategory: (id: number | null, body: Partial<HelpCategory>) =>
    core<{ category: HelpCategory }>(id ? `/help-categories/${id}` : '/help-categories', id ? 'PATCH' : 'POST', body),
  removeCategory: (id: number) => core<void>(`/help-categories/${id}`, 'DELETE'),
  settings: () => core<{ help_center: HelpCenterSettings }>('/help-center'),
  saveSettings: (body: Partial<HelpCenterSettings>) =>
    core<{ help_center: HelpCenterSettings }>('/help-center', 'PATCH', body),
  reports: () => core<HelpReports>('/help-reports'),
  aiSwitch: (enabled?: boolean) =>
    useAuthStore.getState().api.request<{ enabled: boolean }>(
      '/help-center-source',
      enabled === undefined ? {} : { method: 'PUT', body: JSON.stringify({ enabled }) },
      AI_BASE,
    ),
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const inputClass = 'h-10 px-3 rounded-[6px] border border-[#E5E7EB] bg-white text-[13px]';
export const buttonClass =
  'h-10 px-4 rounded-[6px] border border-[#D1D5DB] bg-white text-[13px] font-medium text-[var(--omni-primary)] cursor-pointer disabled:opacity-40';
export const primaryClass =
  'h-10 px-4 rounded-[6px] bg-[var(--omni-primary)] text-white text-[13px] font-semibold cursor-pointer disabled:opacity-40';
export const cardClass = 'bg-white rounded-[12px] border border-[#E5E7EB] p-4 space-y-3';
export const bodyClass =
  'text-[14px] leading-7 text-[#111827] [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:font-semibold [&_a]:underline [&_img]:max-w-full [&_ul]:list-disc [&_ul]:ps-6 [&_ol]:list-decimal [&_ol]:ps-6 [&_table]:border-collapse [&_td]:border [&_td]:px-2 [&_th]:border [&_th]:px-2 [&_pre]:bg-[#F3F4F6] [&_pre]:p-3';
