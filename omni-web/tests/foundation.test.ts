import { describe, expect, it, beforeEach } from 'vitest';
import { applyBrandTokens, DEFAULT_BRANDING, isValidHexColor } from '@/design-system/branding';
import {
  applyDocumentDirection,
  detectInitialLocale,
  resolvePipeLocaleText,
  setAppLocale,
} from '@/app/i18n';
import { arePhasePlaceholdersEnabled } from '@/app/featureFlags';
import { findSectionForPath, hasRole, NAV_SECTIONS } from '@/app/navigation';
import { buildModulePlaceholderMetas } from '@/app/router';

describe('Design System Branding, Navigation, Feature Flags & i18n RTL', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.style.cssText = '';
    document.documentElement.dir = 'ltr';
    document.documentElement.lang = 'en';
  });

  it('validates hex colors and injects runtime CSS tokens', () => {
    expect(isValidHexColor('#0C646E')).toBe(true);
    expect(isValidHexColor('#invalid')).toBe(false);

    applyBrandTokens({
      product_name: 'Fonex Custom',
      primary_color: '#114455',
      primary_dark_color: '#0A2233',
      accent_color: '#22AA88',
    });

    expect(document.documentElement.style.getPropertyValue('--omni-primary')).toBe('#114455');
    expect(document.documentElement.style.getPropertyValue('--omni-primary-dark')).toBe('#0A2233');
    expect(document.documentElement.style.getPropertyValue('--omni-accent')).toBe('#22AA88');
    expect(document.title).toBe('Fonex Custom');
  });

  it('falls back to default brand colors on invalid input', () => {
    applyBrandTokens({ primary_color: 'red', accent_color: '' });
    expect(document.documentElement.style.getPropertyValue('--omni-primary')).toBe(
      DEFAULT_BRANDING.primary_color
    );
  });

  it('switches document direction between LTR and RTL and persists locale', () => {
    expect(detectInitialLocale()).toBe('en');
    setAppLocale('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar');
    expect(detectInitialLocale()).toBe('ar');

    applyDocumentDirection('en');
    expect(document.documentElement.dir).toBe('ltr');

    expect(resolvePipeLocaleText('API available | Permission: denied | Not Subscribed')).toBe(
      'Permission: denied'
    );
    expect(resolvePipeLocaleText('Plain text')).toBe('Plain text');
  });

  it('defines 6 sections and 25 nav entries with single canonical Livechat Settings route', () => {
    expect(NAV_SECTIONS).toHaveLength(6);
    const totalChildren = NAV_SECTIONS.reduce((acc, s) => acc + (s.children?.length ?? 0), 0);
    expect(totalChildren).toBe(28);

    const moduleRoutes = buildModulePlaceholderMetas(true);
    expect(moduleRoutes).toHaveLength(1);
    // Phase 11 B1 implemented Organization -> Business Info.
    expect(moduleRoutes.some((r) => r.path === 'organization/business-info')).toBe(false);
    // Phase 11 S1 implemented Organization -> Users, so one fewer placeholder.
    expect(moduleRoutes.some((r) => r.path === 'organization/users')).toBe(false);
    // Phase 9 S4: Campaigns is a real screen now.
    expect(moduleRoutes.some((r) => r.path === 'setup/campaigns')).toBe(false);
    // Phase 7 S5: Custom Tools is a real screen now.
    expect(moduleRoutes.some((r) => r.path === 'agentic-ai/custom-tools')).toBe(false);
    // Phase 7 AI UI: AI Analytics is a real screen now (supervisor+).
    expect(moduleRoutes.some((r) => r.path === 'agentic-ai/analytics')).toBe(false);
    // Phase 7 S6: AI Channels is a real screen now.
    expect(moduleRoutes.some((r) => r.path === 'agentic-ai/channels')).toBe(false);
    // Phase 7 S4: MCPs is a real screen now.
    expect(moduleRoutes.some((r) => r.path === 'agentic-ai/mcps')).toBe(false);
    // Phase 7 S2/S3: Agents, Skills and Knowledge Base are real screens now.
    expect(moduleRoutes.some((r) => r.path === 'agentic-ai/agents')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'agentic-ai/skills')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'agentic-ai/knowledge-base')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'supervisor/reports')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'supervisor/livechat-settings')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'setup/livechat-settings')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'supervisor/workgroups')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'supervisor/realtime-monitor')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'setup/channels')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'setup/language')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'service-desk/inbox')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'service-desk/ticketing')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'service-desk/contacts')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'service-desk/faq')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'setup/custom-fields')).toBe(false);
    expect(moduleRoutes.some((r) => r.path === 'setup/automation')).toBe(false);

    expect(findSectionForPath('/supervisor/workgroups')?.id).toBe('supervisor-hub');
    expect(findSectionForPath('/setup/channels')?.id).toBe('setup');
    expect(findSectionForPath('/setup/livechat-settings', 'admin')?.id).toBe('setup');
    expect(findSectionForPath('/setup/livechat-settings', 'supervisor')?.id).toBe(
      'supervisor-hub'
    );
    expect(findSectionForPath('/home')?.id).toBe('home');

    expect(hasRole('admin', 'supervisor')).toBe(true);
    expect(hasRole('supervisor', 'admin')).toBe(false);
    expect(hasRole('agent', 'agent')).toBe(true);
  });

  it('gates future-phase placeholder routes off in release builds by default', () => {
    expect(arePhasePlaceholdersEnabled({ DEV: false })).toBe(false);
    expect(arePhasePlaceholdersEnabled({ DEV: true })).toBe(true);
    expect(arePhasePlaceholdersEnabled({ DEV: false, VITE_ENABLE_PHASE_PLACEHOLDERS: 'true' })).toBe(
      true
    );
    expect(
      arePhasePlaceholdersEnabled({ DEV: true, VITE_ENABLE_PHASE_PLACEHOLDERS: 'false' })
    ).toBe(false);
    expect(buildModulePlaceholderMetas(false)).toEqual([]);
  });
});
