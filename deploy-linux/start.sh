#!/usr/bin/env bash
set -euo pipefail

settings=$(node /app/postfix-config.mjs)
mail_host=${settings%%$'\n'*}
size=${settings##*$'\n'}

install -d -m 0700 -o node -g node /data
postconf -e \
    "myhostname = $mail_host" \
    "myorigin = \$myhostname" \
    "mydestination =" \
    "mynetworks = 127.0.0.0/8, [::1]/128" \
    "inet_interfaces = all" \
    "relay_domains = regexp:/etc/postfix/cloud-mail-domains" \
    "relay_transport = lmtp:[127.0.0.1]:2525" \
    "local_transport = error:local delivery disabled" \
    "smtpd_relay_restrictions = reject_unauth_destination" \
    "smtpd_recipient_restrictions = check_policy_service inet:127.0.0.1:10027" \
    "smtpd_policy_service_timeout = 10s" \
    "smtpd_policy_service_default_action = 451 4.3.5 Mail service temporarily unavailable" \
    "smtpd_sasl_auth_enable = no" \
    "smtpd_helo_required = yes" \
    "disable_vrfy_command = yes" \
    "message_size_limit = $size" \
    "lmtp_destination_concurrency_limit = 5" \
    "smtp_tls_security_level = may" \
    "maillog_file = /dev/stdout"

if [[ -e /tls/fullchain.pem || -e /tls/privkey.pem ]]; then
    test -s /tls/fullchain.pem && test -s /tls/privkey.pem || {
        echo "Install both /tls/fullchain.pem and /tls/privkey.pem for SMTP STARTTLS" >&2
        exit 1
    }
    postconf -e "smtpd_tls_security_level = may" \
        "smtpd_tls_cert_file = /tls/fullchain.pem" "smtpd_tls_key_file = /tls/privkey.pem"
else
    postconf -e "smtpd_tls_security_level = none" "smtpd_tls_cert_file =" "smtpd_tls_key_file ="
fi

# Debian's default master.cf chroots these daemons. This container supplies its own filesystem isolation.
postconf -F 'smtp/inet/chroot=n' 'smtp/unix/chroot=n' 'lmtp/unix/chroot=n'
postfix check

postfix start-fg &
postfix_pid=$!
setpriv --reuid=node --regid=node --init-groups node /app/server.mjs &
app_pid=$!

stop() {
    trap - TERM INT
    postfix stop >/dev/null 2>&1 || true
    kill -TERM "$app_pid" 2>/dev/null || true
    wait "$app_pid" "$postfix_pid" 2>/dev/null || true
}
trap 'stop; exit 0' TERM INT
status=0
wait -n "$app_pid" "$postfix_pid" || status=$?
stop
exit "$status"
