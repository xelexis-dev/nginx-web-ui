import {
  StatusBadge,
  Icon,
  Banner,
  Button,
  PageHeader,
  buttonClassName,
} from "@repo/ui";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import { webFont } from "../web-font";

const meta = {
  title: "UI/PageHeader",
  component: PageHeader,
  parameters: {
    docs: {
      subtitle: "페이지 제목과 그 페이지의 주요 동작",
      description: {
        component: [
          "`PageHeader`는 페이지마다 하나의 `<h1>`을 그린다. 제목은 `--fs-2xl`(넓은 화면 24px, 좁은 화면 20px).",
          "",
          "- `eyebrow`: 제목 위의 돌아가기 링크나 위치. 링크는 호출하는 쪽이 만든다(웹은 `next/link`).",
          "- `description`: 한 줄 요약(개수, 기준 시각 등).",
          "- `actions`: 버튼이나 버튼 모양 링크(`buttonClassName`). 좁은 화면에서는 제목 아래로 내려간다.",
        ].join("\n"),
      },
    },
  },
  args: {
    title: "리버스 프록시",
    description: "서버 13개 · 활성 11 · 미적용 2",
    actions: (
      <a href="#new" className={buttonClassName({ size: "sm" })}>
        새 서버
      </a>
    ),
  },
  argTypes: {
    eyebrow: { control: false },
    actions: { control: false },
    title: { control: "text" },
    description: { control: "text" },
  },
} satisfies Meta<typeof PageHeader>;
export default meta;
type Story = StoryObj<typeof meta>;

/** 목록 페이지. 「새 서버」는 이동이라 버튼 모양의 링크다. */
export const List: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { level: 1 })).toHaveTextContent(
      "리버스 프록시",
    );
    await expect(canvas.getByRole("link", { name: "새 서버" })).toBeVisible();
  },
};

/** 제목만: 위치 링크·요약·동작이 없는 페이지. */
export const TitleOnly: Story = {
  name: "제목만",
  args: { description: undefined, actions: undefined },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole("heading")).toHaveLength(1);
    await expect(canvas.getByRole("heading", { level: 1 })).toHaveTextContent(
      "리버스 프록시",
    );
    await expect(canvas.queryByRole("link")).toBeNull();
  },
};

/** 요약 없이 동작만: 제목과 동작이 한 줄에 놓인다. */
export const WithActionsOnly: Story = {
  name: "제목과 동작",
  args: {
    description: undefined,
    actions: (
      <>
        <Button
          size="sm"
          variant="secondary"
          type="button"
          onClick={fn().mockName("새로고침")}
        >
          새로고침
        </Button>
        <a href="#new" className={buttonClassName({ size: "sm" })}>
          새 서버
        </a>
      </>
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { level: 1 })).toHaveTextContent(
      "리버스 프록시",
    );
    await expect(
      canvas.getByRole("button", { name: "새로고침" }),
    ).toBeVisible();
    await expect(canvas.getByRole("link", { name: "새 서버" })).toBeVisible();
  },
};

/** 상세 페이지: 돌아가기 링크, 상태, 여러 동작. */
export const Detail: Story = {
  args: {
    eyebrow: (
      <a href="#list">
        <Icon name="arrowLeft" size={14} /> 리버스 프록시 목록
      </a>
    ),
    title: "api.example.test",
    description: "주의 · 5xx 2.8%",
    actions: (
      <>
        <Button size="sm" variant="dangerOutline" onClick={fn().mockName("삭제")}>
          삭제
        </Button>
        <a href="#edit" className={buttonClassName({ size: "sm" })}>
          수정
        </a>
      </>
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole("heading")).toHaveLength(1);
    await expect(canvas.getByRole("heading", { level: 1 })).toHaveTextContent(
      "api.example.test",
    );
    await expect(
      canvas.getByRole("link", { name: "리버스 프록시 목록" }),
    ).toBeVisible();
  },
};

function ResultActions() {
  const [sent, setSent] = useState(false);
  return (
    <div>
      <div style={{ display: "flex", gap: "var(--gap-actions)" }}>
        <Button variant="secondary" onClick={() => setSent(true)}>테스트 발송</Button>
        <a href="#edit" className={buttonClassName({ variant: "secondary" })}>수정</a>
      </div>
      {sent ? <Banner tone="error" title="테스트 발송 실패: HTTP 500 Internal Server Error" /> : null}
    </div>
  );
}
/** 동작의 결과는 제목과 버튼 아래의 따로 된 한 줄에 나온다. 제목과 버튼은 움직이지 않는다. */
export const ActionResult: Story = {
  name: "동작의 결과",
  args: { ...Detail.args, title: "Operations", description: undefined, actions: <ResultActions /> },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = canvas.getByRole("heading", { level: 1 });
    const button = canvas.getByRole("button", { name: "테스트 발송" });
    const place = (element: Element) => {
      const { x, y, width } = element.getBoundingClientRect();
      return [x, y, width].map(Math.round);
    };
    await webFont(canvasElement);
    const before = [place(title), place(button)];
    await userEvent.click(button);
    const result = canvas.getByRole("alert");
    await expect([place(title), place(button)]).toEqual(before);
    await expect(result.getBoundingClientRect().top).toBeGreaterThan(button.getBoundingClientRect().bottom);
    const header = canvasElement.querySelector("[data-page-header]")!;
    await expect(result.getBoundingClientRect().width).toBeCloseTo(header.getBoundingClientRect().width, 0);
  },
};

export const WithInfo: Story = {
  args: {
    info: "이 영역과 설정을 설명합니다. 현재 상태와 이 페이지 동작의 결과는 화면에 그대로 둡니다.",
  },
};

export const Status: Story = {
  args: {
    title: "운영 서버",
    descriptionVariant: "meta",
    status: <StatusBadge tone="success">사용 중</StatusBadge>,
    description: (
      <>
        서울 <span>관리자</span>
      </>
    ),
  },
};

export const Spec: Story = List;
export const States: Story = Status;
export const SpecDark: Story = { ...Spec, globals: { theme: "dark" } };
export const StatesDark: Story = { ...States, globals: { theme: "dark" } };
