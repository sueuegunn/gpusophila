type SliderOptions = {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
};

/** Inputs of the open tab. Each method returns a function that gets the current value. */
class Controls {
  private readonly parent: HTMLElement;

  constructor(parent: HTMLElement) {
    this.parent = parent;
  }

  addSlider({label, min, max, step, value}: SliderOptions): () => number {
    const input = document.createElement('input');
    Object.assign(input, {type: 'range', min, max, step, value});
    const output = document.createElement('output');
    const show = (): void => {
      output.textContent = input.value;
    };
    input.addEventListener('input', show);
    show();
    this.addRow(label, input, output);
    return () => input.valueAsNumber;
  }

  addSelect(label: string, options: readonly string[], initial: string): () => string {
    const select = document.createElement('select');
    select.append(...options.map((option) => new Option(option, option, false, option === initial)));
    this.addRow(label, select);
    return () => select.value;
  }

  private addRow(label: string, ...inputs: HTMLElement[]): void {
    const row = document.createElement('label');
    row.append(label, ...inputs);
    this.parent.append(row);
  }
}

export {Controls};
