import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { setAppLocale } from '@/app/i18n';
import { OmniSidebar } from '@/components/shell/OmniSidebar';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

function show(path = '/service-desk/inbox') {
  const router = createMemoryRouter([{ path: '*', element: <OmniSidebar /> }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

describe('the narrow sidebar', () => {
  beforeEach(async () => {
    await setAppLocale('en');
    useAuthStore.setState({ role: 'admin' });
    useUiStore.setState({ sidebarCollapsed: true, openAccordionId: null });
  });

  it('opens the pages of a section beside itself, outside the list that scrolls', async () => {
    const user = userEvent.setup();
    const router = show();
    expect(screen.queryByTestId('nav-flyout-service-desk')).not.toBeInTheDocument();

    const button = screen.getByRole('button', { name: 'Service Desk' });
    await user.click(button);

    const flyout = screen.getByTestId('nav-flyout-service-desk');
    expect(screen.getByTestId('omni-sidebar')).not.toContainElement(flyout);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.click(within(flyout).getByTestId('nav-item-contacts'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/service-desk/contacts'));
    expect(flyout).not.toBeInTheDocument();
  });

  it('switches to another section and closes on a second press, Escape or a press elsewhere', async () => {
    const user = userEvent.setup();
    show();
    const desk = screen.getByTestId('nav-section-service-desk');
    await user.click(desk);
    await user.click(screen.getByTestId('nav-section-setup'));
    expect(screen.queryByTestId('nav-flyout-service-desk')).not.toBeInTheDocument();
    expect(screen.getByTestId('nav-flyout-setup')).toBeInTheDocument();
    await user.click(screen.getByTestId('nav-section-setup'));
    expect(screen.queryByTestId('nav-flyout-setup')).not.toBeInTheDocument();

    await user.click(desk);
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('nav-flyout-service-desk')).not.toBeInTheDocument();
    expect(desk).toHaveFocus();

    await user.click(desk);
    await user.click(document.body);
    expect(screen.queryByTestId('nav-flyout-service-desk')).not.toBeInTheDocument();
  });

  it('closes what was open beside it when it becomes wide again', async () => {
    const user = userEvent.setup();
    show();
    await user.click(screen.getByTestId('nav-section-service-desk'));
    await user.click(screen.getByTestId('sidebar-collapse-btn'));
    expect(screen.queryByTestId('nav-flyout-service-desk')).not.toBeInTheDocument();
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
  });

  it('takes a closed section off the page once its movement is over', async () => {
    act(() => useUiStore.setState({ sidebarCollapsed: false }));
    const user = userEvent.setup();
    show();
    expect(screen.getByTestId('nav-accordion-service-desk')).toBeInTheDocument();
    await user.click(screen.getByTestId('nav-section-service-desk'));
    expect(screen.queryByTestId('nav-accordion-service-desk')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('nav-item-contacts')).not.toBeInTheDocument());
  });
});

describe('the sidebar while it changes its width', () => {
  beforeEach(async () => {
    await setAppLocale('en');
    useAuthStore.setState({ role: 'admin' });
    useUiStore.setState({ sidebarCollapsed: false, openAccordionId: null });
  });

  it('folds the open section at once, so nothing under it flies up', async () => {
    const user = userEvent.setup();
    show();
    expect(screen.getByTestId('nav-item-contacts')).toBeInTheDocument();
    await user.click(screen.getByTestId('sidebar-collapse-btn'));
    expect(screen.queryByTestId('nav-item-contacts')).not.toBeInTheDocument();
    // What stands under it appears in its new place; what stands above it does not move at all.
    expect(screen.getByTestId('nav-section-organization').parentElement).toHaveClass('omni-appear-narrow');
    expect(screen.getByTestId('nav-section-service-desk').parentElement).not.toHaveClass('omni-appear-narrow');
    await user.click(screen.getByTestId('sidebar-collapse-btn'));
    expect(screen.getByTestId('nav-accordion-service-desk')).not.toHaveClass('transition-[grid-template-rows,opacity]');
    expect(screen.getByTestId('nav-section-organization').parentElement).toHaveClass('omni-appear-wide');
  });

  it('keeps the movement for a section that a person opens', async () => {
    const user = userEvent.setup();
    show();
    await user.click(screen.getByTestId('sidebar-collapse-btn'));
    await user.click(screen.getByTestId('sidebar-collapse-btn'));
    await user.click(screen.getByTestId('nav-section-setup'));
    expect(screen.getByTestId('nav-accordion-setup')).toHaveClass('transition-[grid-template-rows,opacity]');
    expect(screen.getByTestId('nav-section-organization').parentElement).not.toHaveClass('omni-appear-wide');
  });
});
