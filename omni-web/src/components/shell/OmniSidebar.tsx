import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  Bot,
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ConciergeBell,
  Home,
  Monitor,
  Wrench,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { OmniLogo } from '@/design-system/OmniLogo';
import { arePhasePlaceholdersEnabled } from '@/app/featureFlags';
import {
  findSectionForPath,
  hasRole,
  NAV_SECTIONS,
  type NavSectionItem,
} from '@/app/navigation';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

function SectionIcon({
  name,
  className,
}: {
  name: NavSectionItem['icon'];
  className?: string;
}) {
  switch (name) {
    case 'home':
      return <Home className={className} />;
    case 'monitor':
      return <Monitor className={className} />;
    case 'service-desk':
      return <ConciergeBell className={className} />;
    case 'agentic-ai':
      return <Bot className={className} />;
    case 'setup':
      return <Wrench className={className} />;
    case 'organization':
      return <Building2 className={className} />;
  }
}

export function OmniSidebar() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation();

  const role = useAuthStore((s) => s.role);
  const workspaceId = useAuthStore((s) => s.selectedWorkspaceId);
  const productName = useAuthStore((s) => s.branding.product_name);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const openAccordionId = useUiStore((s) => s.openAccordionId);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const toggleAccordion = useUiStore((s) => s.toggleAccordion);
  const openAccordion = useUiStore((s) => s.openAccordion);
  // E13: hide "AI evaluation" while the workspace switch is Off (Admins keep access when on the route or switch On).
  const [aiEvaluationOn, setAiEvaluationOn] = useState(false);

  useEffect(() => {
    if (!workspaceId) {
      setAiEvaluationOn(false);
      return undefined;
    }
    let cancelled = false;
    useAuthStore
      .getState()
      .api.getLivechatSettings()
      .then((res) => {
        if (!cancelled) {
          setAiEvaluationOn(res.livechat_settings?.ai_evaluation_enabled === true);
        }
      })
      .catch(() => {
        if (!cancelled) setAiEvaluationOn(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const placeholdersEnabled = arePhasePlaceholdersEnabled();
  const showAiEvalItem =
    aiEvaluationOn ||
    (role === 'admin' && pathname.startsWith('/service-desk/evaluations'));

  const visibleSections = NAV_SECTIONS.filter((s) => hasRole(role, s.minRole))
    .map((s) => ({
      ...s,
      children: s.children?.filter(
        (c) =>
          hasRole(role, c.minRole) &&
          (c.id !== 'ai-evaluation' || showAiEvalItem) &&
          (placeholdersEnabled || c.implemented || c.targetPhase === 0)
      ),
    }))
    .filter((s) => Boolean(s.to) || (s.children && s.children.length > 0));

  const activeSectionId = findSectionForPath(pathname, role)?.id ?? null;

  useEffect(() => {
    const matched = findSectionForPath(pathname, role);
    if (matched?.children?.length) {
      openAccordion(matched.id);
    } else {
      openAccordion(null);
    }
  }, [pathname, role, openAccordion]);

  function handleSectionClick(section: NavSectionItem): void {
    if (section.to) {
      openAccordion(null);
      void navigate(section.to);
      return;
    }
    toggleAccordion(section.id);
  }

  function isChildActive(to: string): boolean {
    return pathname === to || pathname.startsWith(`${to}/`);
  }

  return (
    <aside
      data-testid="omni-sidebar"
      className={clsx(
        'omni-sidebar relative shrink-0 h-screen flex flex-col select-none transition-[width] duration-200 z-30',
        sidebarCollapsed
          ? 'w-[var(--omni-sidebar-collapsed-width)]'
          : 'w-[var(--omni-sidebar-width)]'
      )}
    >
      {/* Protruding collapse chevron tab matching [01]-[49] */}
      <button
        type="button"
        data-testid="sidebar-collapse-btn"
        aria-label={sidebarCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
        aria-expanded={!sidebarCollapsed}
        className="absolute top-[36px] -end-3.5 h-8 w-5 rounded-e-md bg-[var(--omni-primary-dark)] text-white/90 hover:text-white hover:bg-[var(--omni-primary-dark)] flex items-center justify-center shadow-sm cursor-pointer transition-colors"
        onClick={toggleSidebar}
      >
        <ChevronLeft
          className={clsx(
            'h-3.5 w-3.5 transition-transform duration-200 rtl:rotate-180',
            sidebarCollapsed && 'rotate-180 rtl:rotate-0'
          )}
        />
      </button>

      {/* Brand header sized to match [01]/[03] */}
      <div
        className={clsx(
          'flex items-center pt-7 pb-9',
          sidebarCollapsed ? 'justify-center px-3' : 'px-6'
        )}
      >
        <Link to="/" className="focus:outline-none">
          <OmniLogo
            variant="light"
            size="lg"
            compact={sidebarCollapsed}
            productName={(productName || 'fonex').toLowerCase().split(' ')[0]}
          />
        </Link>
      </div>

      {/* Accordion Navigation Menu matched to [01]/[03]/[05] */}
      <nav className="flex-1 px-4 pb-8 space-y-2.5 overflow-y-auto" aria-label="Primary navigation">
        {visibleSections.map((section) => (
          <div key={section.id} className="relative">
            <button
              type="button"
              data-testid={`nav-section-${section.id}`}
              aria-expanded={section.children ? openAccordionId === section.id : undefined}
              className={clsx(
                'relative w-full min-h-[46px] flex items-center justify-between gap-3 rounded-e-[8px] px-4 py-3 text-[16px] leading-snug transition-colors cursor-pointer',
                activeSectionId === section.id
                  ? 'bg-white/12 text-white font-medium before:absolute before:inset-y-0 before:start-0 before:w-1 before:bg-[var(--omni-accent)]'
                  : 'text-white/95 hover:bg-white/10 font-normal'
              )}
              title={sidebarCollapsed ? t(section.labelKey) : undefined}
              onClick={() => handleSectionClick(section)}
            >
              <span className="flex items-center gap-3.5 min-w-0">
                <SectionIcon
                  name={section.icon}
                  className={clsx(
                    'h-5 w-5 shrink-0',
                    activeSectionId === section.id
                      ? 'text-white'
                      : 'text-white/90'
                  )}
                />
                {!sidebarCollapsed && <span className="truncate">{t(section.labelKey)}</span>}
              </span>

              {!sidebarCollapsed && section.children && section.children.length > 0 && (
                openAccordionId === section.id ? (
                  <ChevronDown
                    className={clsx(
                      'h-4 w-4 shrink-0',
                      activeSectionId === section.id
                        ? 'text-white'
                        : 'text-white/80'
                    )}
                  />
                ) : (
                  <ChevronRight
                    className={clsx(
                      'h-4 w-4 shrink-0 rtl:rotate-180',
                      activeSectionId === section.id
                        ? 'text-white'
                        : 'text-white/80'
                    )}
                  />
                )
              )}
            </button>

            {/* Expanded Accordion Children */}
            {!sidebarCollapsed &&
              section.children &&
              section.children.length > 0 &&
              openAccordionId === section.id && (
                <div
                  data-testid={`nav-accordion-${section.id}`}
                  className="mt-1.5 space-y-1"
                >
                  {section.children.map((child) => (
                    <Link
                      key={child.id}
                      to={child.to}
                      data-testid={`nav-item-${child.id}`}
                      className={clsx(
                        'flex items-center min-h-[38px] ps-11 pe-4 py-2 text-[15px] transition-colors',
                        isChildActive(child.to)
                          ? 'text-white font-semibold'
                          : 'text-white/80 hover:text-white font-normal'
                      )}
                    >
                      {t(child.labelKey)}
                    </Link>
                  ))}
                </div>
              )}

            {/* Collapsed Rail Flyout Submenu */}
            {sidebarCollapsed &&
              section.children &&
              section.children.length > 0 &&
              openAccordionId === section.id && (
                <div
                  data-testid={`nav-flyout-${section.id}`}
                  className="absolute top-0 start-[calc(100%+10px)] w-56 rounded-[10px] bg-white border border-[var(--omni-border)] shadow-lg py-2 z-50"
                >
                  <p className="px-4 py-1.5 text-xs font-semibold text-[var(--omni-text-secondary)] uppercase tracking-wide">
                    {t(section.labelKey)}
                  </p>
                  {section.children.map((child) => (
                    <Link
                      key={child.id}
                      to={child.to}
                      className={clsx(
                        'block px-4 py-2 text-[14.5px] transition-colors',
                        isChildActive(child.to)
                          ? 'bg-[var(--omni-badge-teal-bg)] text-[var(--omni-primary)] font-medium'
                          : 'text-[var(--omni-text-primary)] hover:bg-gray-50'
                      )}
                      onClick={() => openAccordion(null)}
                    >
                      {t(child.labelKey)}
                    </Link>
                  ))}
                </div>
              )}
          </div>
        ))}
      </nav>
    </aside>
  );
}
