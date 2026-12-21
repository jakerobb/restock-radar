import type { SpecEntry } from '../api/types';
import type { CompareLine, CompareSection } from './compare';
import { buildSpecSections, withSpecs } from './specCompare';

const entry = (label: string, value: string, o: Partial<SpecEntry> = {}): SpecEntry => ({
  section_id: 'hw',
  section: 'Hardware',
  section_type: 'Standard',
  feature_id: label,
  label,
  kind: 'text',
  value,
  origin: 'published',
  ...o,
});
const group = (label: string): SpecEntry => entry(label, '', { kind: 'group' });
const read = (sections: CompareSection[]) =>
  sections.flatMap((s) =>
    s.lines.map((l) => [s.title, l.group ?? '', l.label, l.cells.map((c) => c?.join(' ') ?? null)]),
  );
const computed = (id: string, cells: CompareLine['cells']): CompareSection => ({
  title: 'Computed',
  lines: [{ id, label: id, cells, best: cells.map(() => false), differs: true }],
});

describe('buildSpecSections', () => {
  it('lines up every entry any product has, in the store’s order, with groups', () => {
    const one = [
      entry('Lens', 'Fixed'),
      group('Optics'),
      entry('Sensor', '8MP', { parent_id: 'Optics' }),
      entry('Weight', '550 g'),
    ];
    const two = [
      entry('Lens', 'Zoom'),
      entry('Zoom', '3x'),
      group('Optics'),
      entry('Sensor', '8MP', { parent_id: 'Optics' }),
    ];
    expect(read(buildSpecSections([one, two]))).toEqual([
      ['Hardware', '', 'Lens', ['Fixed', 'Zoom']],
      ['Hardware', '', 'Zoom', ['–', '3x']],
      ['Hardware', 'Optics', 'Sensor', ['8MP', '8MP']],
      ['Hardware', '', 'Weight', ['550 g', '–']],
    ]);
  });

  it('says yes or no, drops markup and the grid summary, and shows unknown where there is no specification', () => {
    const specs = [
      entry('Face Recognition', 'true', { kind: 'flag' }),
      entry('LEDs', 'White <a href="https://example.com">more</a>'),
      entry('Repeated', 'x', { section_type: 'Overview' }),
    ];
    expect(read(buildSpecSections([specs, []]))).toEqual([
      ['Hardware', '', 'Face Recognition', ['Yes', null]],
      ['Hardware', '', 'LEDs', ['White more', null]],
    ]);
  });

  it('doesn’t count spacing or the kind of dash or quote as a difference', () => {
    const [section] = buildSpecSections([[entry('Voltage', '37-57V DC')], [entry('Voltage', '37—57 V DC')]]);
    expect(section!.lines[0]!.differs).toBe(false);
    const [optics] = buildSpecSections([[entry('Sensor', '1/1.8" 8MP')], [entry('Sensor', '1/1.8” 8MP')]]);
    expect(optics!.lines[0]!.differs).toBe(false);
  });
});

describe('withSpecs', () => {
  const published = buildSpecSections([
    [entry('Max. Power Consumption', '12.5W'), entry('Dimensions', '⌀100 x 95 mm')],
  ]);

  it('drops a published entry a computed line says, and computed dimensions the published ones say better', () => {
    expect(
      withSpecs(
        [computed('power_draw_max_w', [['12.5 W']]), computed('dims', [['95 × 100 × 100 mm']])],
        published,
      ).flatMap((s) => s.lines.map((l) => l.label)),
    ).toEqual(['power_draw_max_w', 'Dimensions']);
  });

  it('keeps the published entry when the computed line doesn’t know it', () => {
    expect(
      withSpecs([computed('power_draw_max_w', [null])], published).flatMap((s) => s.lines.map((l) => l.label)),
    ).toEqual(['power_draw_max_w', 'Max. Power Consumption', 'Dimensions']);
  });

  it('folds the published mounting into the computed one, with the store’s words where it has them', () => {
    const specs = buildSpecSections([
      [entry('Mounting', 'Ceiling, Wall', { section: 'Overview' })],
      [entry('Weight', '1 kg', { section: 'Overview' })],
    ]);
    const rack: CompareSection = {
      title: 'Physical',
      lines: [
        { id: 'rack', label: 'Mounting', cells: [null, ['Not rack-mount']], best: [false, false], differs: true },
      ],
    };
    const result = withSpecs([rack], specs);
    expect(read(result)).toEqual([
      ['Physical', '', 'Mounting', ['Ceiling, Wall', 'Not rack-mount']],
      ['Overview', '', 'Weight', ['–', '1 kg']],
    ]);
  });

  it('keeps the published mounting as it is when there is no computed one', () => {
    const specs = buildSpecSections([[entry('Mounting', 'Ceiling, Wall', { section: 'Overview' })]]);
    expect(read(withSpecs([], specs))).toEqual([['Overview', '', 'Mounting', ['Ceiling, Wall']]]);
  });
});
