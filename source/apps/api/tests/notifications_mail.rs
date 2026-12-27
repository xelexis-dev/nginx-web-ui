use nwui_api::{
    notifications::mail::*,
    notify::{RenderContext, sample_event},
};

#[test]
fn renewal_message_keeps_plaintext_instructions_and_escaped_html_alternative() {
    let mut event = sample_event(1_800_000_000_000);
    assert_eq!(
        mail_content(&event, RenderContext::default()).subject,
        "[nginx-web-ui] 인증서 갱신 필요: example.com 외 1개"
    );
    event.title = "<script> & \"title\"".into();
    event.message = Some("<img src=x onerror=alert(1)>".into());
    let content = mail_content(
        &event,
        RenderContext {
            base_url: Some("https://admin.example.test"),
        },
    );
    // The subject is plain text and follows the title: escaped in the HTML part only.
    assert_eq!(
        content.subject,
        "[nginx-web-ui] <script> & \"title\": example.com 외 1개"
    );
    assert!(content.text.contains("TXT 레코드"));
    assert!(content.text.contains("관리 화면의 인증서"));
    assert!(content.text.contains("인증서 열기"));
    assert!(content.html.contains(">인증서 열기</a>"));
    assert!(
        content
            .text
            .contains("https://admin.example.test/certificates/")
    );
    assert!(
        content
            .html
            .contains("&lt;script&gt; &amp; &quot;title&quot;")
    );
    assert!(!content.html.contains("<script>"));
    assert!(!content.html.contains("<img src=x"));
    assert!(content.html.contains("prefers-color-scheme:dark"));
    assert!(content.html.contains("UTC"));
}

#[test]
fn relative_and_unsafe_links_never_become_mail_buttons() {
    let mut event = sample_event(0);
    event.event = "cert.issued".into();
    let content = mail_content(&event, RenderContext::default());
    assert!(!content.html.contains("href="));
    assert!(!content.text.contains("인증서 열기"));
    event.path = Some("javascript:alert(1)".into());
    let content = mail_content(&event, RenderContext::default());
    assert!(!content.html.contains("href="));
    assert!(!content.text.contains("javascript:"));
}

#[test]
fn non_certificate_notices_name_their_target_in_both_formats() {
    for (kind, path, target) in [
        ("system.backup_failed", "/admin/backups", "백업 열기"),
        ("system.other", "/admin", "자세히 보기"),
    ] {
        let mut event = sample_event(0);
        event.event = kind.into();
        event.title = "작업 실패".into();
        event.message = None;
        event.path = Some(path.into());
        let content = mail_content(&event, RenderContext { base_url: Some("https://admin.example.test") });
        assert!(content.text.contains(&format!("{target} : https://admin.example.test{path}")));
        assert!(content.html.contains(&format!(">{target}</a>")));
        assert!(!content.text.contains("인증서"));
        assert!(!content.html.contains("인증서"));
    }
}
