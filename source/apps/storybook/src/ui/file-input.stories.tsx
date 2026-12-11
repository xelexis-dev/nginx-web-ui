import { Field, FileInput, TextArea, type FileInputProps } from "@repo/ui";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useId, useState } from "react";
import { expect, fn, mocked, userEvent, waitFor, within } from "storybook/test";

const LABEL = "인증서 (PEM)";
const LOADER = "인증서 파일에서 불러오기";
const ACCEPT = ".pem,.crt,.cer,.txt";
const PEM = "-----BEGIN CERTIFICATE-----\n(예시)\n-----END CERTIFICATE-----\n";
const sampleFile = () => new File([PEM], "app.example.com.pem", { type: "application/x-pem-file" });

/** Chooses a real File the way the browser's picker does: a real FileList, then `input` and `change`. */
function chooseFile(input: HTMLInputElement, file: File) {
  const transfer = new DataTransfer();
  transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

/** As in the certificate import form: the TextArea holds the value, the loader fills it. */
function Loader(args: FileInputProps) {
  const id = useId();
  const [text, setText] = useState("");
  return (
    <Field label={LABEL} htmlFor={id} wide>
      {(control) => (
        <>
          <TextArea mono {...control} value={text} onChange={(e) => setText(e.target.value)} />
          <FileInput
            {...args}
            onChange={(e) => {
              args.onChange?.(e);
              void e.currentTarget.files?.[0]?.text().then(setText);
            }}
          />
        </>
      )}
    </Field>
  );
}

const meta = {
  title: "UI/FileInput",
  component: FileInput,
  decorators: [(Story) => <main style={{ maxWidth: 1200, margin: "0 auto", width: "100%" }}><h1 style={{ fontSize: "var(--fs-2xl)", margin: "0 0 20px" }}>파일에서 불러오기</h1><Story /></main>],
  parameters: {
    docs: {
      subtitle: "로컬 파일의 글을 입력 칸에 불러오는 버튼",
      description: {
        component: [
          "secondary sm 버튼 「파일에서 불러오기」다. 안에 화면에 보이지 않는 `<input type=\"file\">`이 있어 키보드, 운영체제의 파일 선택 창, `accept`는 브라우저 그대로 동작한다.",
          "",
          "- **값은 입력 칸에 있다.** 파일 이름과 지우기가 없다. 지우기는 입력 칸에서 한다.",
          "- **고르기만 한다.** `name`이 없어 파일은 폼 제출에 실리지 않는다. 쓰는 쪽이 `onChange`에서 `event.currentTarget.files?.[0]`을 읽고, 그 뒤 입력은 비워져 같은 파일을 다시 골라도 불러온다.",
          "- **이름:** 한 화면에 둘이면 `aria-label`로 무엇을 불러오는지 적는다(「인증서 파일에서 불러오기」).",
          "- **키보드:** Tab으로 들어오면 버튼에 포커스 테두리가 보이고, Enter나 Space로 파일 선택 창을 연다.",
        ].join("\n"),
      },
    },
  },
  args: { accept: ACCEPT, "aria-label": LOADER, onChange: fn() },
  argTypes: {
    accept: { description: "고를 수 있는 파일 형식(확장자나 MIME)" },
    onChange: { description: "파일을 고르면 호출. 파일은 `event.currentTarget.files?.[0]`" },
    disabled: { description: "고를 수 없게 막는다" },
    "aria-label": { description: "무엇을 불러오는지(한 화면에 둘 이상일 때)" },
  },
  render: (args) => <Loader {...args} />,
} satisfies Meta<typeof FileInput>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = { name: "기본" };

/** 파일을 고르면 글이 입력 칸에 들어가고, 입력은 비워진다(같은 파일을 다시 골라도 불러온다). */
export const Loaded: Story = {
  name: "불러옴",
  play: async ({ canvasElement, args }) => {
    const onChange = mocked(args.onChange!);
    onChange.mockClear();
    const canvas = within(canvasElement);
    const input = canvas.getByLabelText<HTMLInputElement>(LOADER);
    chooseFile(input, sampleFile());
    await expect(onChange).toHaveBeenCalledOnce();
    await expect(input.value).toBe("");
    await waitFor(() => expect(canvas.getByLabelText<HTMLTextAreaElement>(LABEL).value).toBe(PEM));
  },
};

export const Disabled: Story = {
  name: "사용 불가",
  args: { disabled: true },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByLabelText(LOADER)).toBeDisabled();
  },
};

/** 좁은 화면(390): 버튼은 글자 폭 그대로다. */
export const Narrow: Story = {
  name: "좁은 화면",
  globals: { viewport: { value: "ui390", isRotated: false } },
  parameters: { viewport: { options: { ui390: { name: "Mobile 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } } },
  play: Loaded.play,
};

/** 키보드: 입력 칸 다음 Tab에 숨은 파일 입력으로 들어오고, 버튼에 포커스 테두리가 보인다. */
export const Keyboard: Story = {
  name: "키보드 포커스",
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = canvas.getByLabelText<HTMLInputElement>(LOADER);
    await userEvent.tab();
    await expect(canvas.getByLabelText(LABEL)).toHaveFocus();
    await userEvent.tab();
    await expect(input).toHaveFocus();
    await expect(input.matches(":focus-visible")).toBe(true);
    await expect(getComputedStyle(input.closest("label")!).outlineStyle).toBe("solid");
  },
};
