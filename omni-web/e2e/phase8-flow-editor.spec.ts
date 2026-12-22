import { expect, test } from '@playwright/test';
import { seedEditor, TYPES } from './support/flowEditor';

interface SavedStep {
  id: string;
  type: string;
  position: { x: number; y: number };
  settings: Record<string, unknown>;
}
interface SavedDraft {
  steps: SavedStep[];
  edges: Array<{ source: string; target: string; source_port: string }>;
}

test.describe('Phase 8 flow editor', () => {
  test('a flow with every node type saves, reloads and saves the same graph', async ({ page }) => {
    test.setTimeout(120_000);
    const server = await seedEditor(page);
    await page.goto('setup/automation/flows/11/canvas');
    await expect(page.getByRole('heading', { name: 'Welcome Flow' })).toBeVisible();

    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    const palette = page.locator('button[draggable="true"]');
    await expect(palette).toHaveCount(TYPES.length);
    for (let i = 0; i < TYPES.length; i += 1) await palette.nth(i).click();

    // Drag and drop from the palette.
    await palette.filter({ hasText: 'Display a static text message' }).dragTo(page.locator('.react-flow__pane'), { targetPosition: { x: 200, y: 500 } });
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('button', { name: 'Fit view' }).click();

    // Fill one drawer, to see that settings make the round trip.
    await page.getByRole('button', { name: 'Set Variable', exact: true }).click();
    const drawer = page.getByRole('region', { name: 'Set Variable' });
    await drawer.getByRole('textbox', { name: 'Variable Name' }).fill('customer');
    await drawer.getByRole('button', { name: 'Save' }).click();

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Flow saved successfully!')).toBeVisible();
    const first = server.saves[0] as SavedDraft;
    expect(first.steps.map((s) => s.type).sort()).toEqual(['start', ...TYPES, 'text'].sort());
    expect(first.edges.length).toBeGreaterThan(0);
    // Screen readers hear an edge by the names of its steps.
    await expect(page.getByRole('group', { name: /^From .+ to /, includeHidden: true })).toHaveCount(first.edges.length);
    expect(first.steps.find((s) => s.type === 'set_variable')!.settings.variable).toBe('customer');

    await page.reload();
    await expect(page.locator('.react-flow__node')).toHaveCount(first.steps.length);
    await expect(page.locator('.react-flow__edge')).toHaveCount(first.edges.length);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => server.saves.length).toBe(2);
    const second = server.saves[1] as SavedDraft;
    expect(second.steps).toEqual(first.steps);
    expect(second.edges).toEqual(first.edges);
  });

  test('a change by someone else keeps the work and offers Reload', async ({ page }) => {
    const server = await seedEditor(page);
    await page.goto('setup/automation/flows/11/canvas');
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('button', { name: /^Start Typing/ }).click();
    server.revision = 9;
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('changed by someone else');
    await expect(page.getByRole('button', { name: 'Start Typing', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    expect(server.saves).toHaveLength(0);
  });

  for (const count of [5, 300]) {
    test(`${count} nodes: a node can be dragged without stalling`, async ({ page }) => {
    const steps: SavedStep[] = [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, settings: {} }];
    const edges: unknown[] = [];
    for (let i = 1; i <= count; i += 1) {
      steps.push({
        id: `s${i}`,
        type: 'set_variable',
        position: { x: 260 * (i % 20), y: 120 * Math.ceil(i / 20) },
        settings: { variable: `v${i}`, value: '' },
      });
      edges.push({ id: `e${i}`, source: steps[i - 1].id, target: `s${i}`, source_port: 'out' });
    }
    const server = await seedEditor(page, { steps: steps.map((s) => ({ ...s, name: s.id })), edges, viewport: { x: 40, y: 40, zoom: 0.25 } });
    await page.goto('setup/automation/flows/11/canvas');
    await expect(page.locator('.react-flow__node')).toHaveCount(count + 1);

    const node = page.locator('.react-flow__node[data-id="s3"]');
    const before = (await node.boundingBox())!;
    const started = Date.now();
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + 200, before.y + 150, { steps: 40 });
    await page.mouse.up();
    const elapsed = Date.now() - started;
    console.log(`${count} nodes: 40 drag moves in ${elapsed} ms`);
    expect((await node.boundingBox())!.x).toBeGreaterThan(before.x + 50);
    // 1.4 to 2.3 s on a developer PC; 100 ms a move would be a visible stall.
    expect(elapsed).toBeLessThan(4_000);

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => server.saves.length).toBe(1);
    expect((server.saves[0] as SavedDraft).steps).toHaveLength(count + 1);
  });
  }

  test('a problem inside a group opens its canvas, centres the step and opens its panel', async ({ page }) => {
    const inner = [
      { id: 'gs', type: 'start', name: 'Start', position: { x: 0, y: 0 }, settings: {} },
      { id: 'deep', type: 'set_variable', name: 'Deep step', position: { x: 2400, y: 1600 }, settings: { variable: '', value: '' } },
    ];
    await seedEditor(page, {
      steps: [
        { id: 'start', type: 'start', name: 'Start', position: { x: 0, y: 0 }, settings: {} },
        { id: 'g', type: 'grouped', name: 'Group', position: { x: 300, y: 0 }, settings: { mode: 'canvas', flow_id: null }, steps: inner, edges: [] },
      ],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });
    await page.route('**/flows/v1/flows/11/publish', (route) =>
      route.fulfill({ status: 422, json: { error: 'flow_format_error', problems: [{ step_id: 'deep', field: 'variable', code: 'required' }] } }),
    );
    await page.goto('setup/automation/flows/11/canvas');
    await page.getByRole('button', { name: 'Save & Activate' }).click();
    await page.getByRole('region', { name: 'Errors' }).getByRole('button', { name: /Deep step/ }).click();
    await expect(page.getByRole('region', { name: 'Set Variable' })).toBeVisible();
    await expect(page.locator('.react-flow__node[data-id="deep"]')).toBeInViewport();
  });
});
