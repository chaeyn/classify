import { describe, expect, it } from 'vitest'
import {
  initialElicitationValues,
  parseElicitationSchema,
  validateElicitationValues,
} from './schema'

describe('parseElicitationSchema', () => {
  it('reads supported fields with titles, descriptions, bounds, and choices', () => {
    const form = parseElicitationSchema({
      type: 'object',
      properties: {
        name: {
          type: 'string',
          title: 'Name',
          description: 'Your name',
          minLength: 2,
          maxLength: 8,
        },
        count: { type: 'number', minimum: 0.5, maximum: 2.5 },
        whole: { type: 'integer' },
        agree: { type: 'boolean', title: 'Agree' },
        mode: { type: 'string', enum: ['a', 'b'] },
        level: {
          oneOf: [{ const: 'low', title: 'Low' }, { const: 'high' }],
        },
      },
      required: ['name', 'mode'],
    })
    expect(form.ok).toBe(true)
    if (!form.ok) return
    expect(form.fields.map((field) => [field.key, field.kind, field.required])).toEqual([
      ['name', 'string', true],
      ['count', 'number', false],
      ['whole', 'number', false],
      ['agree', 'boolean', false],
      ['mode', 'select', true],
      ['level', 'select', false],
    ])
    expect(form.fields[0]).toMatchObject({
      title: 'Name',
      description: 'Your name',
      minLength: 2,
      maxLength: 8,
    })
    expect(form.fields[1]).toMatchObject({ minimum: 0.5, maximum: 2.5, integer: false })
    expect(form.fields[2]).toMatchObject({ integer: true })
    expect(form.fields[4]?.options).toEqual([
      { value: 'a', label: 'a' },
      { value: 'b', label: 'b' },
    ])
    expect(form.fields[5]?.options).toEqual([
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'high' },
    ])
  })

  it('rejects malformed forms and unsupported field types', () => {
    expect(parseElicitationSchema({ type: 'object' }).ok).toBe(false)
    expect(parseElicitationSchema({ type: 'array', properties: {} }).ok).toBe(false)
    expect(
      parseElicitationSchema({ type: 'object', properties: { a: { type: 'array' } } }).ok,
    ).toBe(false)
    expect(
      parseElicitationSchema({
        type: 'object',
        properties: { a: { type: 'string' } },
        required: ['b'],
      }).ok,
    ).toBe(false)
    expect(parseElicitationSchema({ type: 'object', properties: { a: { enum: [] } } }).ok).toBe(
      false,
    )
  })
})

describe('validateElicitationValues', () => {
  const form = parseElicitationSchema({
    type: 'object',
    properties: {
      name: { type: 'string', title: 'Name', minLength: 2, maxLength: 4 },
      count: { type: 'integer', title: 'Count', minimum: 1, maximum: 3 },
      ratio: { type: 'number', title: 'Ratio' },
      agree: { type: 'boolean', title: 'Agree' },
      mode: { type: 'string', title: 'Mode', enum: ['short', 'long'] },
    },
    required: ['name', 'count', 'mode', 'agree'],
  })
  if (!form.ok) throw new Error('form should parse')

  it('requires required keys and omits empty optional keys', () => {
    const content = validateElicitationValues(form.fields, {
      ...initialElicitationValues(form.fields),
      name: 'ok',
      count: '2',
      mode: '0',
      ratio: '',
      agree: false,
    })
    expect(content.errors).toEqual({})
    expect(content.content).toEqual({ name: 'ok', count: 2, mode: 'short', agree: false })
  })

  it('reports lengths, non-finite numbers, integers, ranges, and missing required values', () => {
    const empty = validateElicitationValues(form.fields, initialElicitationValues(form.fields))
    expect(Object.keys(empty.errors).sort()).toEqual(['count', 'mode', 'name'])
    expect(empty.errors['name']).toEqual({ code: 'required', field: 'Name' })
    expect(empty.errors['mode']).toEqual({ code: 'required', field: 'Mode' })

    const full = { name: 'ok', count: '2', mode: '1', agree: false, ratio: 'Infinity' }
    const nonFinite = validateElicitationValues(form.fields, full)
    expect(nonFinite.errors['ratio']).toEqual({ code: 'number', field: 'Ratio' })

    const fractional = validateElicitationValues(form.fields, { ...full, ratio: '', count: '1.5' })
    expect(fractional.errors['count']).toEqual({ code: 'integer', field: 'Count' })

    const low = validateElicitationValues(form.fields, { ...full, ratio: '', count: '0' })
    expect(low.errors['count']).toEqual({ code: 'minimum', field: 'Count', min: 1 })

    const high = validateElicitationValues(form.fields, { ...full, ratio: '', count: '4' })
    expect(high.errors['count']).toEqual({ code: 'maximum', field: 'Count', max: 3 })

    const short = validateElicitationValues(form.fields, { ...full, ratio: '', name: 'a' })
    expect(short.errors['name']).toEqual({ code: 'minLength', field: 'Name', min: 2 })

    const long = validateElicitationValues(form.fields, { ...full, ratio: '', name: 'abcde' })
    expect(long.errors['name']).toEqual({ code: 'maxLength', field: 'Name', max: 4 })
  })
})
