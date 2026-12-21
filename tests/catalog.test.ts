import { expect, test } from 'claude-code/testing'
import { modelChoices, modelOptions } from '../hooks/catalog'

const model = (name: string) => ({ name, isCloud: /[:-]cloud$/.test(name) })

test('the picker collapses latest aliases on each source while keeping the selected ID', () => {
  const models = ['glm-5.3:cloud', 'glm-5.3:latest-cloud', 'glm-5.3', 'glm-5.3:latest', 'glm-5.3:q4'].map(model)
  const choices = modelChoices(models)
  expect(choices.map(item => item.name)).toEqual(['glm-5.3', 'glm-5.3:cloud', 'glm-5.3:q4'])
  expect(modelOptions(choices).map(row => row.label)).toEqual(['GLM 5.3 Local', 'GLM 5.3 Cloud', 'GLM 5.3 (q4)'])
  expect(modelOptions(modelChoices(models, 'glm-5.3:latest-cloud'))[1]).toEqual({ value: 'glm-5.3:latest-cloud', label: 'GLM 5.3 Cloud' })
  const selected = modelChoices(models, 'glm-5.3:latest').map(item => item.name)
  expect(selected).toContain('glm-5.3:latest')
  expect(selected).not.toContain('glm-5.3')
  expect(modelChoices([...models].reverse(), 'glm-5.3:latest').map(item => item.name)).toEqual(selected)
})

test('remote tags and explicit cloud aliases share a row without hiding sizes or releases', () => {
  const models = ['gpt-oss:20b-cloud', 'gpt-oss:20b:cloud', 'gpt-oss:120b-cloud', 'deepseek:1017-cloud', 'deepseek:1214-cloud'].map(model)
  models.push({ name: 'gpt-oss:20b', isCloud: true })
  const options = modelOptions(modelChoices(models, 'gpt-oss:20b-cloud'))
  expect(options.map(row => row.label)).toEqual(['DeepSeek (1017) Cloud', 'DeepSeek (1214) Cloud', 'GPT-OSS (120b) Cloud', 'GPT-OSS (20b) Cloud'])
  expect(options.at(-1)?.value).toBe('gpt-oss:20b-cloud')
})

test('search exposes dated cloud releases alongside the rolling version', () => {
  const models = ['flash:cloud', 'flash:1017-cloud', 'flash:1214-cloud', 'flash:20b-cloud', 'pro:0813-cloud', 'local:1214'].map(model)
  expect(modelOptions(models, 'flash:1017-cloud', false).map(row => row.value)).toEqual([
    'flash:cloud', 'flash:1017-cloud', 'flash:20b-cloud', 'pro:0813-cloud', 'local:1214',
  ])
  expect(modelOptions(models, 'flash:cloud', true).map(row => row.value)).toEqual(models.map(row => row.name))
})

test('available recommendations lead the picker with friendly labels and no invented models', () => {
  const models = ['other', 'deepseek-v4.1-flash:cloud', 'kimi-k3.1-pro:cloud', 'kimi-k3.1:cloud'].map(model)
  const choices = modelChoices(models)
  expect(choices.map(item => item.name)).toEqual(['kimi-k3.1-pro:cloud', 'deepseek-v4.1-flash:cloud', 'kimi-k3.1:cloud', 'other'])
  expect(modelOptions(choices).map(row => row.label)).toEqual(['Kimi K3.1 Pro Cloud', 'DeepSeek v4.1 Flash Cloud', 'Kimi K3.1 Cloud', 'Other'])
  expect(modelChoices([model('other')]).map(item => item.name)).toEqual(['other'])
})
