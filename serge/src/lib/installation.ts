// Texte « cloud-config » à coller à la création du petit serveur du robot.
// Le serveur installe Node.js et ffmpeg, télécharge le robot depuis le site (avec la clé du robot),
// le lance en service qui redémarre tout seul, se met à jour chaque nuit et redémarre si besoin.

export function scriptInstallation(urlSite: string, jeton: string): string {
  return `#cloud-config
package_update: true
package_upgrade: true
packages: [ffmpeg, curl, ca-certificates, unattended-upgrades]
write_files:
  - path: /etc/serge-robot.env
    permissions: "0600"
    content: |
      SERGE_SITE=${urlSite}
      SERGE_JETON=${jeton}
      SERGE_SESSION=/var/lib/serge-robot/session
  - path: /usr/local/bin/serge-maj
    permissions: "0755"
    content: |
      #!/bin/bash
      # Télécharge la dernière version du robot depuis le site et redémarre si elle a changé.
      set -e
      . /etc/serge-robot.env
      mkdir -p /opt/serge-robot/neuf
      cd /opt/serge-robot/neuf
      for f in package.json serge-robot.mjs; do
        curl -fsS -H "Authorization: Bearer $SERGE_JETON" "$SERGE_SITE/api/robot/fichier/$f" -o "$f"
      done
      if ! cmp -s package.json ../package.json || ! cmp -s serge-robot.mjs ../serge-robot.mjs; then
        cp package.json serge-robot.mjs ..
        cd .. && npm install --omit=dev --no-audit --no-fund
        systemctl restart serge-robot || true
      fi
  - path: /etc/systemd/system/serge-robot.service
    content: |
      [Unit]
      Description=Serge, robot WhatsApp du matériel ETB
      After=network-online.target
      Wants=network-online.target
      [Service]
      EnvironmentFile=/etc/serge-robot.env
      WorkingDirectory=/opt/serge-robot
      ExecStart=/usr/bin/node /opt/serge-robot/serge-robot.mjs
      Restart=always
      RestartSec=10
      [Install]
      WantedBy=multi-user.target
  - path: /etc/systemd/system/serge-maj.service
    content: |
      [Unit]
      Description=Mise à jour du robot Serge
      [Service]
      Type=oneshot
      ExecStart=/usr/local/bin/serge-maj
  - path: /etc/systemd/system/serge-maj.timer
    content: |
      [Unit]
      Description=Mise à jour quotidienne du robot Serge
      [Timer]
      OnCalendar=*-*-* 03:30:00
      Persistent=true
      [Install]
      WantedBy=timers.target
  - path: /etc/apt/apt.conf.d/51serge-auto
    content: |
      Unattended-Upgrade::Automatic-Reboot "true";
      Unattended-Upgrade::Automatic-Reboot-Time "04:15";
      APT::Periodic::Update-Package-Lists "1";
      APT::Periodic::Unattended-Upgrade "1";
runcmd:
  - curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  - apt-get install -y nodejs
  - mkdir -p /opt/serge-robot /var/lib/serge-robot/session
  - /usr/local/bin/serge-maj
  - systemctl daemon-reload
  - systemctl enable --now serge-robot.service serge-maj.timer
  - timedatectl set-timezone Europe/Paris
`;
}
