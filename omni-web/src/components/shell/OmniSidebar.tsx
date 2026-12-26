import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  Bot,
  Building2,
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
import { SidebarFlyout } from './SidebarFlyout';
import { SidebarFold } from './SidebarFold';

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
  // The narrow sidebar opens a section beside itself, under the button that was pressed.
  const [flyout, setFlyout] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const closeFlyout = useCallback(() => setFlyout(null), []);
  // While the bar itself changes its width, a section opens and closes at once: two movements in two
  // directions look restless. The movement stays for a section that a person opens.
  const [lastCollapsed, setLastCollapsed] = useState(sidebarCollapsed);
  const [widthChanged, setWidthChanged] = useState(false);
  if (lastCollapsed !== sidebarCollapsed) {
    setLastCollapsed(sidebarCollapsed);
    setWidthChanged(true);
  }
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
    setFlyout(null);
    setWidthChanged(false);
  }, [pathname, role, openAccordion]);

  function handleSectionClick(section: NavSectionItem, anchor: HTMLElement): void {
    setWidthChanged(false);
    if (section.to) {
      setFlyout(null);
      openAccordion(null);
      void navigate(section.to);
      return;
    }
    if (sidebarCollapsed) setFlyout((open) => (open?.id === section.id ? null : { id: section.id, anchor }));
    else toggleAccordion(section.id);
  }

  function isChildActive(to: string): boolean {
    return pathname === to || pathname.startsWith(`${to}/`);
  }

  const openIndex = visibleSections.findIndex((s) => s.id === openAccordionId);
  const flyoutSection = sidebarCollapsed && visibleSections.find((s) => s.id === flyout?.id);
  const width = sidebarCollapsed ? 'w-[var(--omni-sidebar-collapsed-width)]' : 'w-[var(--omni-sidebar-width)]';
  // Texts fade where they are and icons keep their place, so nothing jumps while the width changes.
  const fading = clsx(
    'transition-opacity duration-150 motion-reduce:transition-none',
    sidebarCollapsed ? 'opacity-0' : 'opacity-100'
  );

  return (
    // The page takes its new width once; only the bar above it moves. On a narrow screen the open bar lies over it.
    <div className={clsx('relative shrink-0 h-screen z-30 max-lg:w-[var(--omni-sidebar-collapsed-width)]', width)}>
      <aside
        data-testid="omni-sidebar"
        className={clsx(
          'omni-sidebar absolute inset-y-0 start-0 flex flex-col select-none transition-[width] duration-200 ease-out motion-reduce:transition-none',
          width
        )}
      >
        {/* Protruding collapse chevron tab matching [01]-[49] */}
        <button
          type="button"
          data-testid="sidebar-collapse-btn"
          aria-label={sidebarCollapsed ? t('nav.expandSidebar') : t('nav.collapseSidebar')}
          aria-expanded={!sidebarCollapsed}
          className="absolute top-[36px] -end-3.5 h-8 w-5 rounded-e-md bg-[var(--omni-primary-dark)] text-white flex items-center justify-center shadow-sm cursor-pointer transition-colors"
          onClick={() => {
            setFlyout(null);
            toggleSidebar();
          }}
        >
          <ChevronLeft
            className={clsx(
              'h-3.5 w-3.5 transition-transform duration-200 motion-reduce:transition-none rtl:rotate-180',
              sidebarCollapsed && 'rotate-180 rtl:rotate-0'
            )}
          />
        </button>

        {/* Brand header sized to match [01]/[03] */}
        <div className="overflow-hidden ps-5 pt-7 pb-9">
          <Link to="/" className="inline-flex whitespace-nowrap rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[var(--omni-accent)]">
            <OmniLogo
              variant="light"
              size="lg"
              nameHidden={sidebarCollapsed}
              productName={(productName || 'fonex').toLowerCase().split(' ')[0]}
            />
          </Link>
        </div>

        {/* Accordion Navigation Menu matched to [01]/[03]/[05] */}
        <nav
          className={clsx(
            'flex-1 px-3 pb-8 space-y-2.5 overflow-y-auto overflow-x-hidden [scrollbar-color:rgb(255_255_255/0.25)_transparent]',
            sidebarCollapsed ? '[scrollbar-width:none]' : '[scrollbar-width:thin]'
          )}
          aria-label={t('nav.mainMenu')}
          onScroll={closeFlyout}
        >
          {visibleSections.map((section, index) => {
            const active = activeSectionId === section.id;
            const hasChildren = Boolean(section.children?.length);
            const open = !sidebarCollapsed && hasChildren && openAccordionId === section.id;
            return (
              <div
                key={section.id}
                className={clsx(
                  widthChanged &&
                    openIndex >= 0 &&
                    index > openIndex &&
                    (sidebarCollapsed ? 'omni-appear-narrow' : 'omni-appear-wide')
                )}
              >
                <button
                  type="button"
                  data-nav-section={section.id}
                  data-testid={`nav-section-${section.id}`}
                  aria-expanded={hasChildren ? open || (sidebarCollapsed && flyout?.id === section.id) : undefined}
                  className={clsx(
                    'relative w-full min-h-[46px] flex items-center gap-3.5 overflow-hidden rounded-e-[8px] ps-4 pe-3 py-3 text-[16px] leading-snug transition-colors cursor-pointer',
                    active
                      ? 'bg-[var(--omni-brand-raised)] text-white font-medium before:absolute before:inset-y-0 before:start-0 before:w-1 before:bg-[var(--omni-accent)]'
                      : 'text-white hover:bg-[var(--omni-brand-raised)] font-normal'
                  )}
                  title={sidebarCollapsed ? t(section.labelKey) : undefined}
                  onClick={(event) => handleSectionClick(section, event.currentTarget)}
                >
                  <SectionIcon
                    name={section.icon}
                    className={clsx('h-5 w-5 shrink-0', 'text-white')}
                  />
                  <span className={clsx('min-w-0 flex-1 truncate text-start', fading)}>{t(section.labelKey)}</span>
                  {hasChildren && (
                    <span className={clsx('shrink-0', fading)} aria-hidden="true">
                      <ChevronRight
                        className={clsx(
                          'h-4 w-4 transition-transform duration-200 motion-reduce:transition-none',
                          open ? 'rotate-90' : 'rtl:rotate-180',
                          'text-white'
                        )}
                      />
                    </span>
                  )}
                </button>

                {hasChildren && (
                  <SidebarFold open={open} still={widthChanged} testId={`nav-accordion-${section.id}`}>
                    <div className="space-y-1 pt-1.5">
                      {section.children?.map((child) => (
                        <Link
                          key={child.id}
                          to={child.to}
                          data-testid={`nav-item-${child.id}`}
                          className={clsx(
                            'flex items-center min-h-[38px] whitespace-nowrap ps-[50px] pe-4 py-2 text-[15px] transition-colors',
                            isChildActive(child.to)
                              ? 'text-white font-semibold'
                              : 'text-[var(--omni-on-brand-soft)] hover:text-white font-normal'
                          )}
                        >
                          {t(child.labelKey)}
                        </Link>
                      ))}
                    </div>
                  </SidebarFold>
                )}
              </div>
            );
          })}
        </nav>
      </aside>
      {flyout && flyoutSection && (
        <SidebarFlyout section={flyoutSection} anchor={flyout.anchor} isActive={isChildActive} onClose={closeFlyout} />
      )}
    </div>
  );
}
