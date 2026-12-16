export function applyOutlineTodoControl(
  todoBtn: HTMLButtonElement,
  checked: boolean | null,
  ariaLabel: string,
): void {
  if (checked === null) {
    todoBtn.classList.add("hidden");
    todoBtn.classList.remove("inline-flex");
    return;
  }
  todoBtn.classList.remove("hidden");
  todoBtn.classList.add("inline-flex");
  todoBtn.setAttribute("aria-checked", String(checked));
  todoBtn.setAttribute("aria-label", ariaLabel);
  if (checked) {
    todoBtn.className =
      "ml-1 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-primary bg-primary text-primary-foreground transition-colors";
    todoBtn.innerHTML =
      '<svg class="size-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5 10 17.5 19 6.5"/></svg>';
  } else {
    todoBtn.className =
      "ml-1 inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-foreground/45 bg-background text-transparent transition-colors hover:border-primary";
    todoBtn.innerHTML = "";
  }
}

export interface OutlineItemLayoutInput {
  readonly dom: HTMLDivElement;
  readonly contentDOM: HTMLDivElement;
  readonly guideBtn: HTMLButtonElement;
  readonly collapsed: boolean;
  readonly hasChildren: boolean;
  readonly isReadOnly: boolean;
  readonly isMobileCanvas: boolean;
  readonly hasTodo: boolean;
  readonly guideAriaLabel: string;
  readonly isDocumentTopLevel: boolean;
}

/** Computes gutter/content offsets and guide visibility for one outline item row. */
export function applyOutlineItemLayout(input: OutlineItemLayoutInput): void {
  const { dom, contentDOM, guideBtn, collapsed, hasChildren, isReadOnly } = input;
  guideBtn.setAttribute("aria-label", input.guideAriaLabel);
  dom.setAttribute("data-readonly", String(isReadOnly));

  let guideLeft = "38px";
  if (input.isMobileCanvas) guideLeft = "23px";
  else if (isReadOnly) guideLeft = "20px";
  guideBtn.style.left = guideLeft;
  if (hasChildren && !collapsed) {
    guideBtn.classList.remove("hidden");
    guideBtn.classList.add("flex");
  } else {
    guideBtn.classList.add("hidden");
    guideBtn.classList.remove("flex");
  }

  let gutterBase = 52;
  if (input.isDocumentTopLevel) gutterBase = 4;
  else if (input.isMobileCanvas) gutterBase = 38;
  else if (isReadOnly) gutterBase = 34;
  let todoExtra = 0;
  if (input.hasTodo) todoExtra = input.isMobileCanvas ? 27 : 22;
  const contentPad = gutterBase + todoExtra + 10;
  dom.style.setProperty("--inkade-content-pad", `${contentPad}px`);
  contentDOM.style.setProperty("--inkade-parent-content-pad", `${contentPad}px`);
  contentDOM.style.paddingLeft = `${contentPad}px`;
}
