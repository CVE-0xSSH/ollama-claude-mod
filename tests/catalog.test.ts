import { expect, test } from 'claude-code/testing'
import { modelOptions } from '../hooks/catalog'

const model = (name: string) => ({ name, isCloud: /[:-]cloud$/.test(name) })

test('the picker collapses latest aliases on each source while keeping the selected ID', () => {
  const models = ['glm-5.3:cloud', 'glm-5.3:latest-cloud', 'glm-5.3', 'glm-5.3:latest', 'glm-5.3:q4'].map(model)
  expect(modelOptions(models).options).toEqual([
    { value: 'glm-5.3', label: 'GLM 5.3 Local' },
    { value: 'glm-5.3:cloud', label: 'GLM 5.3 Cloud' },
    { value: 'glm-5.3:q4', label: 'GLM 5.3 (q4)' },
  ])
  for (const id of ['glm-5.3:latest-cloud', 'glm-5.3:latest']) {
    const selected = modelOptions(models, id).options
    expect(selected.map(row => row.value)).toContain(id)
    expect(modelOptions(models.toReversed(), id).options).toEqual(selected)
  }
})

test('remote tags and explicit cloud aliases share a row without hiding sizes or releases', () => {
  const models = ['gpt-oss:20b-cloud', 'gpt-oss:20b:cloud', 'gpt-oss:120b-cloud', 'deepseek:1017-cloud', 'deepseek:1214-cloud'].map(model)
  models.push({ name: 'gpt-oss:20b', isCloud: true })
  const { options } = modelOptions(models, 'gpt-oss:20b-cloud')
  expect(options.map(row => row.label)).toEqual(['DeepSeek (1017) Cloud', 'DeepSeek (1214) Cloud', 'GPT-OSS (120b) Cloud', 'GPT-OSS (20b) Cloud'])
  expect(options.at(-1)?.value).toBe('gpt-oss:20b-cloud')
})

test('search exposes dated cloud releases alongside the rolling version', () => {
  const models = ['flash:cloud', 'flash:1017-cloud', 'flash:1214-cloud', 'flash:20b-cloud', 'pro:0813-cloud', 'local:1214'].map(model)
  const { options, hiddenVersions } = modelOptions(models, 'flash:1017-cloud', false)
  expect(hiddenVersions).toBe(true)
  expect(options.map(row => row.value)).toEqual(['flash:1017-cloud', 'flash:20b-cloud', 'flash:cloud', 'local:1214', 'pro:0813-cloud'])
  expect(modelOptions(models).options).toHaveLength(models.length)
  const versions = (selected: string, isCloud: boolean) =>
    modelOptions([model('flash:cloud'), { name: 'flash:1017', isCloud }], selected, false).options.map(row => row.value)
  expect(versions('flash:1017-cloud', true)).toContain('flash:1017-cloud')
  expect(versions('flash:1017', true)).toContain('flash:1017')
  expect(versions('flash:1017-cloud', false)).not.toContain('flash:1017-cloud')
})

test('available recommendations lead the picker with friendly labels and no invented models', () => {
  const models = ['other', 'deepseek-v4.1-flash:cloud', 'kimi-k3.1-pro:cloud', 'kimi-k3.1:cloud'].map(model)
  const { options } = modelOptions(models)
  expect(options.map(row => row.label)).toEqual(['Kimi K3.1 Pro Cloud', 'DeepSeek v4.1 Flash Cloud', 'Kimi K3.1 Cloud', 'Other'])
  expect(modelOptions([model('other')]).options).toEqual([{ value: 'other', label: 'Other' }])
})
