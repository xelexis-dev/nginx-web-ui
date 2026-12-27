import { TemplatePreview } from "./preview";
// Template: a list page (Storybook only). The contract a list screen follows, built from @repo/ui
// alone with sample values: header with the create action, one flush card with a filter strip and
// the table, and an empty state in the table's place. Nothing is saved.
import {
  Button,
  EmptyState,
  FilterChips,
  Icon,
  InfoTip,
  PageHeader,
  SearchField,
  SectionNav,
  StatusBadge,
  Surface,
  Switch,
  Table,
  Td,
  Th,
  Tr,
  buttonClassName,
  type Tone,
} from "@repo/ui";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { productFrame, productViewports } from "../product/frame";
import styles from "./templates.module.css";
import { PROXY_TABS } from "@/app/(app)/nav-links";
import Link from "../product/adapters/next-link";

interface Row {
  id: string;
  name: string;
  enabled: boolean;
  /** What an enabled server says; a disabled one says only that. */
  health: { tone: Tone; label: string; reason?: string };
  port: number;
  target: string;
  tls: { tone?: Tone; label: string };
  pending?: boolean;
}

const ROWS: Row[] = [
  {
    id: "s1",
    name: "app.example.test",
    enabled: true,
    health: { tone: "success", label: "활성" },
    port: 80,
    target: "app_pool",
    tls: { tone: "success", label: "HTTPS · 62일" },
  },
  {
    id: "s2",
    name: "api.example.test",
    enabled: true,
    health: { tone: "warning", label: "주의", reason: "DNS TXT 대기" },
    port: 80,
    target: "http://192.0.2.12:8080",
    tls: { tone: "warning", label: "TXT 대기" },
    pending: true,
  },
  {
    id: "s3",
    name: "legacy-billing-system-with-a-long-name.example.test",
    enabled: false,
    health: { tone: "success", label: "활성" },
    port: 8080,
    target: "http://192.0.2.31:9000",
    tls: { label: "HTTP" },
  },
];

type Filter = "all" | "active" | "disabled" | "attention";

const FILTERS: Record<Filter, { label: string; has: (r: Row) => boolean }> = {
  all: { label: "전체", has: () => true },
  active: { label: "활성", has: (r) => r.enabled },
  disabled: { label: "비활성", has: (r) => !r.enabled },
  attention: {
    label: "확인 필요",
    has: (r) => r.enabled && r.health.tone !== "success",
  },
};

function Health({ row }: { row: Row }) {
  if (!row.enabled) return <StatusBadge tone="neutral">비활성</StatusBadge>;
  const badge = (
    <StatusBadge tone={row.health.tone}>{row.health.label}</StatusBadge>
  );
  return row.health.reason ? (
    <InfoTip trigger={badge}>{row.health.reason}</InfoTip>
  ) : (
    badge
  );
}

function ListTemplate({ rows: initial }: { rows: Row[] }) {
  const [rows, setRows] = useState(initial);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = rows.filter(
    (r) =>
      FILTERS[filter].has(r) &&
      `${r.name} ${r.port} ${r.target}`.toLowerCase().includes(q),
  );
  return (
    <TemplatePreview className={styles.page}>
      <PageHeader
        title="리버스 프록시"
        actions={
          <a href="#new" className={buttonClassName()}>
            <Icon name="plus" />새 서버
          </a>
        }
      />
      <SectionNav
        label="프록시 구성"
        items={PROXY_TABS}
        currentPath="/reverse-proxy"
        renderLink={(props) => <Link {...props} />}
      />
      <Surface
        flush
        toolbar={
          <>
            <FilterChips
              label="상태 필터"
              value={filter}
              onChange={(value) => setFilter(value as Filter)}
              options={Object.entries(FILTERS).map(([value, { label, has }]) => ({
                value,
                label,
                count: rows.filter(has).length,
              }))}
            />
            <SearchField
              label="서버 검색"
              value={query}
              onChange={setQuery}
              placeholder="도메인 · 포트 · 대상"
            />
            <p className={styles.count} aria-live="polite">
              {shown.length}/{rows.length}
            </p>
          </>
        }
      >
        <Table label="리버스 프록시 서버" density="comfortable" narrow="stacked">
          <thead>
            <tr>
              <Th>서버</Th>
              <Th>상태</Th>
              <Th align="end">포트</Th>
              <Th>대상</Th>
              <Th>TLS</Th>
              <Th>활성</Th>
              <Th>
                <span className={styles.srOnly}>작업</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <Tr>
                <Td colSpan={7}>
                  {rows.length === 0 ? (
                    <EmptyState
                      title="등록된 서버가 없습니다"
                      action={
                        <a
                          href="#new"
                          className={buttonClassName({
                            variant: "secondary",
                            size: "sm",
                          })}
                        >
                          새 서버
                        </a>
                      }
                    />
                  ) : (
                    <EmptyState
                      title="조건에 맞는 서버가 없습니다"
                      action={
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setFilter("all");
                            setQuery("");
                          }}
                        >
                          필터 초기화
                        </Button>
                      }
                    />
                  )}
                </Td>
              </Tr>
            ) : null}
            {shown.map((r) => (
              <Tr key={r.id} pending={r.pending}>
                <Td
                  cell="primary"
                  wrap
                  icon={<Icon name="server" size={16} />}
                >
                  <a href={`#${r.id}`}>{r.name}</a>
                  {r.pending ? (
                    <>
                      {" "}
                      <StatusBadge
                        tone="info"
                        variant="outline"
                        size="sm"
                        dot={false}
                      >
                        미적용
                      </StatusBadge>
                    </>
                  ) : null}
                </Td>
                <Td cell="status" label="상태">
                  <Health row={r} />
                </Td>
                <Td numeric label="포트">
                  {r.port}
                </Td>
                <Td mono wrap label="대상">
                  {r.target}
                </Td>
                <Td label="TLS" tone={r.tls.tone}>
                  {r.tls.label}
                </Td>
                <Td cell="action" label="활성">
                  <Switch
                    size="sm"
                    checked={r.enabled}
                    onCheckedChange={(enabled) =>
                      setRows((all) =>
                        all.map((row) =>
                          row.id === r.id ? { ...row, enabled } : row,
                        ),
                      )
                    }
                    label={`${r.name} 활성`}
                  />
                </Td>
                <Td cell="action" label="작업">
                  <a
                    href={`#${r.id}-edit`}
                    className={buttonClassName({
                      variant: "ghost",
                      size: "sm",
                    })}
                    title="수정"
                    aria-label={`${r.name} 수정`}
                  >
                    <Icon name="pencil" size={16} />
                  </a>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Surface>
    </TemplatePreview>
  );
}

const meta = {
  id: "templates-list",
  title: "Templates/목록",
  component: ListTemplate,
  tags: ["!autodocs"],
  parameters: { layout: "fullscreen", viewport: { options: productViewports } },
  decorators: [
    productFrame(() => ({
      path: "/reverse-proxy",
      label: "리버스 프록시",
      role: "editor",
    })),
  ],
  args: { rows: ROWS },
} satisfies Meta<typeof ListTemplate>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: "목록" };
export const Empty: Story = { name: "처음(행 없음)", args: { rows: [] } };
export const Narrow: Story = {
  name: "목록 · 390",
  globals: { viewport: { value: "p390", isRotated: false } },
};

export const Dark: Story = { globals: { theme: "dark" } };
