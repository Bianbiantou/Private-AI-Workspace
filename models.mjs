// Older Codex builds accept an explicit 6.3 Astra model but list only 6.2.
// Respect an explicit entry (including a hidden one) and the server's default.
export function visibleModels(catalog) {
  const models = catalog.filter(m => !m.hidden && m.efforts?.length).map(({hidden, ...model}) => model);
  const previous = models.findIndex(m => m.id === 'gpt-6.2-astra');
  if (previous >= 0 && !catalog.some(m => m.id === 'gpt-6.3-astra')) {
    models.splice(Math.max(1, previous), 0, {
      id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', isDefault: false, defaultEffort: 'medium',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
    });
  }
  return models;
}
