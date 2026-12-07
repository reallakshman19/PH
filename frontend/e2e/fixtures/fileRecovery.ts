import type { Page } from '@playwright/test';

export async function openFileRecovery(page: Page) {
  const trigger = page.getByRole('button', { name: 'Recovery', exact: true });
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  return page.getByRole('dialog', { name: 'File Recovery', exact: true });
}

export async function editableCopyAction(page: Page) {
  return (await openFileRecovery(page)).getByRole('button', { name: 'Download editable copy', exact: true });
}
