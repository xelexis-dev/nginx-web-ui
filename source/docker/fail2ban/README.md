# fail2ban 연동

호스트의 fail2ban 이 nginx-web-ui 의 로그를 읽고 밴하도록 붙이는 방법.
**이 파일들은 컨테이너 안에서 동작하지 않는다** — 이미지에는 참고용으로만 들어 있고
(`/usr/share/nginx-web-ui/fail2ban/`), 실제로는 호스트에 복사해서 쓴다.

## 왜 앱 전용 로그가 따로 있나

로그인 **성공과 실패가 nginx access.log 에서 구분되지 않는다.** 로그인 요청은 성공해도 실패해도
같은 상태 코드로 끝나고, 실패가 401 을 내지 않는다.

그래서 앱이 `/var/log/nginx-web-ui/auth.log` 에 fail2ban 이 파싱할 수 있는 한 줄을 직접 쓴다:

```
2026-08-09T14:05:00.123Z nginx-web-ui auth-failure ip=203.0.113.5 reason=bad_credentials
```

`reason` 은 `bad_credentials`, `account_disabled`, `ip_throttled`, `account_throttled`,
`account_pending` 중 하나다.
`account_pending` 은 승인을 기다리는 계정, `ip_throttled` 는 로그인 제한으로 거절된 시도,
`account_throttled` 는 한 계정에 틀린 인증 앱 코드가 많이 입력되어 거절된 코드다. 동봉한 filter 는
이 세 줄을 세지 않는다. IPv6 는 `/64` 대역이 로그인 제한을 함께 쓰므로, `ip_throttled` 를 세면 직접 실패하지
않은 주소까지 밴할 수 있다. `account_throttled` 를 세면 다른 사람 때문에 막힌 계정 주인의 주소를 밴할 수 있다.

정리하면 로그는 두 갈래이고 역할이 다르다:

| 로그 | 경로 | 잡는 것 |
|---|---|---|
| 앱 인증 실패 | `/var/log/nginx-web-ui/auth.log` | 로그인 브루트포스 |
| nginx access/error | `/var/log/nginx/*.log` | 스캐너·봇·4xx 폭주 |

## 설치

**1. 로그 디렉토리를 호스트로 마운트한다**

```bash
docker run ... \
  -v /srv/nginx-web-ui/log/nginx:/var/log/nginx \
  -v /srv/nginx-web-ui/log/app:/var/log/nginx-web-ui \
  ...
```

compose 를 쓰면 `docker-compose.yml` 의 `nginx-log` / `app-log` 볼륨을 호스트 경로로 바꾼다.

**2. 파일을 꺼내 호스트 fail2ban 에 넣는다**

```bash
docker cp nginx-web-ui:/usr/share/nginx-web-ui/fail2ban/filter.d/nginx-web-ui-auth.conf \
  /etc/fail2ban/filter.d/
docker cp nginx-web-ui:/usr/share/nginx-web-ui/fail2ban/jail.d/nginx-web-ui.conf \
  /etc/fail2ban/jail.d/
```

**3. `jail.d/nginx-web-ui.conf` 의 `logpath` 를 실제 마운트 경로로 고친다**
(위 예시라면 `/srv/nginx-web-ui/log/app/auth.log`, `/srv/nginx-web-ui/log/nginx/error.log`)

`auth.log`는 UTC로 기록됩니다. 제공된 필터는 초까지만 읽으므로 `[nginx-web-ui-auth]`에 `logtimezone = UTC`를 지정하세요. 호스트가 다른 시간대를 쓰면 최근 로그인 실패가 차단 집계 시간에서 벗어날 수 있습니다. 예시 파일에는 이 설정이 들어 있습니다. 이전에 복사한 파일은 다시 적용하기 전에 확인하세요. 두 로그의 시간대가 다를 수 있으므로 `[DEFAULT]`에는 지정하지 마세요.

`error.log`의 오프셋 없는 시각은 기본적으로 호스트 fail2ban의 시간대로 해석합니다. 컨테이너 `TZ`를 호스트와 맞추거나, `[nginx-botsearch]`의 `logtimezone`에 같은 고정 오프셋을 지정하세요(`TZ` 미설정은 `UTC`, 한국은 `UTC+0900`). `logtimezone`은 지역명·일광절약시간 자동 전환을 지원하지 않으므로 해당 지역은 호스트와 `TZ`를 맞추세요. [공식 옵션 설명](https://manpages.debian.org/trixie/fail2ban/jail.conf.5.en.html#logtimezone)을 확인하세요.

**4. filter 를 실측한다 — 넘어가지 말 것**

```bash
fail2ban-regex /srv/nginx-web-ui/log/app/auth.log \
  /etc/fail2ban/filter.d/nginx-web-ui-auth.conf
```

실제 IP가 있는 `bad_credentials`, `account_disabled` 줄이 `matched`에 포함되는지 확인하세요.
`ip_throttled`, `account_throttled`, `account_pending`과 `ip=-` 줄은 차단 대상에서 제외하므로 `missed`에 포함돼도 정상입니다.

> 제공된 필터와 jail은 실행 중인 fail2ban에서 검증하지 않았습니다. 정규식이 일치해도 최근 실패가 `findtime` 안에 집계되는지는 별도로 확인해야 합니다.

**5. 적용**

```bash
fail2ban-client reload
fail2ban-client status nginx-web-ui-auth
```

## ★ 반드시 확인할 것 — DOCKER-USER 체인

Docker 로 publish 한 포트(80/443/8080)로 오는 트래픽은 **DNAT 을 거쳐 FORWARD 로 흐른다.**
fail2ban 기본 action 은 `INPUT` 에 규칙을 넣으므로, 밴 목록에는 IP 가 올라가는데
**실제로는 하나도 막히지 않는다.** 두 jail 에 `chain = DOCKER-USER` 를 반드시 지정해야 한다
(동봉한 jail 예시에는 들어 있다).

`[DEFAULT]` 에는 지정하지 않는다. 호스트의 모든 jail 에 적용되므로 `sshd` 같은 다른 jail 의 밴이
목록에만 보이고 실제로는 막히지 않는다.

검증: 밴이 한 번 걸린 뒤 두 체인을 차례로 확인한다. `f2b-` 체인은 첫 밴 때 만들어진다.

```bash
iptables -S DOCKER-USER             # f2b-nginx-web-ui-auth 로 보내는 규칙이 있어야 한다
iptables -S f2b-nginx-web-ui-auth   # 밴한 IP 의 REJECT 규칙이 있어야 한다
```

IPv6 주소는 `ip6tables` 로 확인한다.

## 예전 예시를 복사해 쓰고 있다면

예전 예시는 `ignoreip`, `banaction`, `chain` 을 `[DEFAULT]` 에 두었다. 그래서 `sshd` 같은 호스트의
다른 jail 도 `DOCKER-USER` 에 규칙을 넣어 실제로 막지 못할 수 있다. 다음과 같이 고친다.

1. `/etc/fail2ban/jail.d/nginx-web-ui.conf` 에서 `[DEFAULT]` 와 그 아래 세 설정을 지우고, 같은 세 설정을
   `[nginx-web-ui-auth]` 와 `[nginx-botsearch]` 에 각각 넣는다.
2. `ignoreip` 에 직접 추가한 주소도 함께 옮긴다. `/etc/fail2ban/jail.local` 의 `[DEFAULT]` 에 적어 둔
   `ignoreip` 주소도 두 jail 에 적는다. 이제 두 jail 에는 그 값이 쓰이지 않는다. 다른 jail 에서도
   밴하지 않을 주소는 `jail.local` 의 `[DEFAULT]` 에도 적는다.
3. `systemctl restart fail2ban` 으로 다시 시작한다. `reload` 는 이미 넣은 방화벽 규칙을 옮기지 않는다.
4. `iptables -S DOCKER-USER` 에 `f2b-sshd` 처럼 다른 jail 로 보내는 규칙이 남아 있지 않은지 확인한다.

## 로그 로테이션

로그 디렉토리를 볼륨으로 노출하면 **로그가 컨테이너 재생성 후에도 계속 누적된다**
(그 전에는 컨테이너와 함께 사라졌다). 호스트 logrotate 를 걸 것:

```
/srv/nginx-web-ui/log/nginx/*.log {
    daily
    rotate 14
    compress
    missingok
    notifempty
    postrotate
        docker exec nginx-web-ui nginx -s reopen
    endscript
}

/srv/nginx-web-ui/log/app/auth.log {
    weekly
    rotate 8
    compress
    missingok
    notifempty
    copytruncate
}
```

앱 로그는 `copytruncate` 만 쓴다 — API 는 시작할 때 `auth.log` 를 append 모드로 연 뒤
계속 열어 둔다. 파일을 옮기면 컨테이너를 다시 시작할 때까지 옮긴 파일에 기록하므로 jail 은
새 줄을 보지 못한다. `copytruncate` 는 같은 파일을 그 자리에서 비우므로 앱이 이어서 기록한다.
nginx 로그는 위처럼 옮긴 뒤 `nginx -s reopen` 을 실행한다. 회전할 때 접속 통계가 최대 2분 정도
빠질 수 있다.

## 앞에 프록시나 CDN 이 있다면

호스트 방화벽은 **직접 연결한 상대의 IP** 만 본다. 프록시나 CDN 을 거친 요청은 방문자 IP 를 밴해도
막히지 않고, 프록시 IP 를 밴하면 그 프록시를 쓰는 모든 사용자가 막힌다. 이런 요청은 프록시나 CDN 에서
막고, 프록시의 IP 를 두 jail 의 `ignoreip` 에 추가한다.

- **CDN 뒤의 서버:** 서버별 **"엣지 / 프록시 뒤 배치 (실 IP 복원)"** 설정을 켜야 `access.log` 에
  실제 방문자 IP 가 남는다.
- **외부 프록시 뒤의 관리 UI(:8080):** 앱이 기록하는 IP 는 항상 그 프록시의 IP 다. 프록시가 보내는
  `X-Real-IP` 와 `X-Forwarded-For` 는 쓰지 않는다. `ignoreip` 에 프록시 IP 가 없으면 로그인 실패
  몇 번으로 프록시 전체가 막힌다.
- 관리 UI 를 이 제품의 리버스 프록시(대상 `http://127.0.0.1:8080`)로 공개하면 방문자 IP 가 남는다.

## 한계

- 밴은 **호스트 방화벽**이 집행한다. 이 앱은 관여하지 않는다.
- 앱 로그는 계정 열거를 돕지 않도록 **이메일을 남기지 않는다.** 어떤 계정이 공격받는지는
  관리 UI 의 감사 로그에서 `auth:login-locked` 항목으로 확인한다(계정이 잠긴 순간 1건 기록).
