import { test, expect } from '@playwright/test';

test('新建实验 → 添加组件 → 播放/暂停', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('/');
  await expect(page.getByRole('button', { name: '演示' })).toBeVisible();

  await page.locator('button.card', { hasText: '滑块' }).first().click();
  await expect(page.locator('.outliner')).toContainText('滑块');

  await page.getByRole('button', { name: '播放实验' }).first().click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: '暂停实验' }).first().click();
  await expect(page.locator('.timeline')).toContainText('已暂停');
  expect(errors).toEqual([]);
});

test('演示模式隐藏编辑面板并可批注', async ({ page }) => {
  await page.goto('/');
  await page.locator('button.card', { hasText: '滑块' }).first().click();
  await page.getByRole('button', { name: '演示' }).click();

  await expect(page.locator('.pbar')).toBeVisible();
  await expect(page.locator('.palette')).toHaveCount(0);
  await expect(page.locator('.inspector')).toHaveCount(0);

  await page.getByRole('button', { name: '批注' }).first().click();
  const ink = page.locator('canvas[data-annotation]');
  await expect(ink).toBeVisible();
  const box = await ink.boundingBox();
  if (box) {
    await page.mouse.move(box.x + 220, box.y + 180);
    await page.mouse.down();
    await page.mouse.move(box.x + 340, box.y + 260, { steps: 5 });
    await page.mouse.up();
  }
  // 退出演示（无批注确认时直接退出；有批注会弹 confirm）
  page.once('dialog', (d) => void d.accept());
  await page.keyboard.press('Escape');
  await expect(page.locator('.pbar')).toHaveCount(0);
});

test('记录实验数据并显示在数据表', async ({ page }) => {
  await page.goto('/');
  await page.locator('button.card', { hasText: '滑块' }).first().click();
  await page.locator('button.data-btn').click();
  await page.getByRole('button', { name: '记录当前帧' }).click();
  await expect(page.locator('.lab tbody tr')).toHaveCount(1);
  await expect(page.locator('.lab')).toContainText('滑块');
});
