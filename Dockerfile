# Let's Stream It panel: container image.
#
# Run it with Docker Compose (see docker-compose.yml):
#   docker compose up -d
#
# The image holds the panel plus the audio engines it starts on the same
# machine: Icecast 2, Liquidsoap, ffmpeg, MediaMTX and Red5 Free. The image
# also holds PostgreSQL: the entrypoint starts it on 127.0.0.1:5432 and
# creates the database on first start. Set DATABASE_URL to use an external
# database instead. Migrations run on start. Station files and the database
# live in /var/lib/letsstreamit, a named volume.
#
# Not in this image yet: Red5 Pro. Use the full installer on a host for it
# (see README, "Run it in Docker").

# Icecast KH: built from source in its own stage, so the compilers stay out
# of the runtime image. The tag and checksum match install.sh (IKH_REF).
FROM debian:trixie-slim AS icecast-kh
ARG IKH_REF=icecast-2.4.0-kh22
ARG IKH_SHA256=86d449eb5f4c7d4b6bfb8a2967660b6105cfbe73f91e19f1649b4f799581ec8c
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl build-essential pkg-config libxml2-dev libxslt1-dev libogg-dev libvorbis-dev libcurl4-openssl-dev libssl-dev \
 && curl --proto '=https' --tlsv1.2 -fsSL -o /tmp/icecast-kh.tar.gz \
      "https://github.com/karlheyes/icecast-kh/archive/refs/tags/${IKH_REF}.tar.gz" \
 && echo "${IKH_SHA256}  /tmp/icecast-kh.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/icecast-kh.tar.gz -C /tmp \
 && cd /tmp/icecast-kh-${IKH_REF} \
 && if grep -qs 'xmlStructuredErrorFunc) (void \*userData, const xmlError' "$(pkg-config --variable=includedir libxml-2.0)/libxml2/libxml/xmlerror.h"; then \
      sed -i 's/\(config_xml_parse_failure (void[[:space:]]*\*[[:space:]]*[a-z]*,[[:space:]]*\)xmlErrorPtr /\1const xmlError * /' src/cfgfile.h src/cfgfile.c; \
    fi \
 && ./configure --prefix=/opt/icecast-kh --with-openssl \
 && make -j"$(nproc)" \
 && make install \
 && cd / && rm -rf /tmp/icecast-kh*

FROM node:24-trixie-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Ship this tree as /source, not the pinned release archive.
ENV INSTALL_PINNED_SOURCE=0
RUN npm run build \
 && npm prune --omit=dev

FROM node:24-trixie-slim
# Pinned versions. Change them together with install.sh (MTX_VERSION,
# RED5_FREE_VERSION). The checksums must match the release files.
ARG TARGETARCH
ARG MTX_VERSION=v1.21.1
ARG MTX_SHA256_AMD64=653abc672a3e693f8d3b2717752492fdcfb8072291ec108d03d3dd857411b0ee
ARG MTX_SHA256_ARM64=6a3aa635fb60ea9b8d566ec306f0a42ff1b6b52a3942bc2baffbe55880d4c3dd
ARG RED5_FREE_VERSION=2.0.53
ARG RED5_FREE_SHA256=ffa2a396806bc94fb61cf0015c1c22dacc8c1e447b1cc0226228e9baa2ebb34e
# SRS, RSAS and Shoutcast are x86_64 builds only, so the arm64 image skips
# them. Shoutcast 1.9.8 is 32-bit and needs libc6-i386.
ARG SRS_VERSION=6.0-r3
ARG SRS_SHA256=ecf2bbbbb759b2a77ce6f262854849fdd68f0e5c1b82de92d4283709dddbcc33
ARG RSAS_VERSION=1.0.7
ARG RSAS_SHA256=149fe7dd16dc7e1252db15781a0defeb5c7b993c155b8d09977ca0bf499f0f9f
ARG SC2_SHA256=d288b301378bef1f3fe2b58c6209aefd205ebcb66a2353860e39dd6fd5dea750
ARG SC1_SHA256=bb3a6eea5178ee79a014bbf0192bc44447c7a0c4fceb8872b9580153ba434fe6
# Liquidsoap: Debian trixie ships 2.3.2, but the panel needs 2.4.6 or newer
# (playlist fixes). Take the current release from the Liquidsoap project's
# own repository, the same way install.sh does.
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl icecast2 ffmpeg openjdk-21-jre-headless postgresql \
 && install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL -o /etc/apt/keyrings/liquidsoap.asc https://repo.liquidsoap.info/liquidsoap.asc \
 && curl -fsSL -o /etc/apt/sources.list.d/liquidsoap.sources \
      https://repo.liquidsoap.info/v2.4.7/deb/trixie/liquidsoap.sources \
 && apt-get update \
 && apt-get install -y --no-install-recommends liquidsoap \
 && case "$TARGETARCH" in amd64) MTX_SHA="$MTX_SHA256_AMD64";; arm64) MTX_SHA="$MTX_SHA256_ARM64";; *) echo "no MediaMTX build for $TARGETARCH" >&2; exit 1;; esac \
 && curl -fsSL -o /tmp/mediamtx.tar.gz \
      "https://github.com/bluenviron/mediamtx/releases/download/${MTX_VERSION}/mediamtx_${MTX_VERSION}_linux_${TARGETARCH}.tar.gz" \
 && echo "${MTX_SHA}  /tmp/mediamtx.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/mediamtx.tar.gz -C /usr/local/bin mediamtx \
 && chmod 0755 /usr/local/bin/mediamtx \
 && rm /tmp/mediamtx.tar.gz \
 && curl -fsSL -o /tmp/red5-free.tar.gz \
      "https://github.com/Red5/red5-server/releases/download/v${RED5_FREE_VERSION}/red5-server-${RED5_FREE_VERSION}.tar.gz" \
 && echo "${RED5_FREE_SHA256}  /tmp/red5-free.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/red5-free.tar.gz -C /opt \
 && mv /opt/red5-server /opt/red5 \
 && chown -R node:node /opt/red5 \
 && rm /tmp/red5-free.tar.gz \
 && apt-get purge -y --auto-remove curl \
 && rm -rf /var/lib/postgresql/* /etc/postgresql/* /var/lib/apt/lists/*
# Nginx with the RTMP module, SRS, RSAS and Shoutcast. Each download is
# checked with its SHA-256 before it is unpacked.
RUN apt-get update \
 && apt-get install -y --no-install-recommends nginx-light libnginx-mod-rtmp curl unzip \
 && if [ "$TARGETARCH" = "amd64" ]; then \
    apt-get install -y --no-install-recommends libc6-i386 \
 && curl -fsSL -o /tmp/srs.zip \
      "https://github.com/ossrs/srs/releases/download/v${SRS_VERSION}/SRS-CentOS7-x86_64-${SRS_VERSION}.zip" \
 && echo "${SRS_SHA256}  /tmp/srs.zip" | sha256sum -c - \
 && unzip -q /tmp/srs.zip -d /tmp/srs \
 && install -D -m 0755 /tmp/srs/SRS-CentOS7-x86_64-${SRS_VERSION}/usr/local/srs/objs/srs /usr/local/bin/srs \
 && curl -fsSL -o /tmp/rsas.tar.gz \
      "https://www.rocketbroadcaster.com/streaming-audio-server/downloads/ubuntu-14.04/rsas-${RSAS_VERSION}-linux_amd64.tar.gz" \
 && echo "${RSAS_SHA256}  /tmp/rsas.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/rsas.tar.gz -C /tmp \
 && install -d -m 0755 /opt/rsas/templates /opt/rsas/webroot \
 && install -m 0755 /tmp/rsas-${RSAS_VERSION}-linux_amd64/rsas /opt/rsas/rsas \
 && cp -R /tmp/rsas-${RSAS_VERSION}-linux_amd64/templates/. /opt/rsas/templates/ \
 && for a in css images js; do if [ -d /tmp/rsas-${RSAS_VERSION}-linux_amd64/$a ]; then cp -R /tmp/rsas-${RSAS_VERSION}-linux_amd64/$a /opt/rsas/webroot/; fi; done \
 && curl -fsSL -o /tmp/sc2.tar.gz \
      "http://download.nullsoft.com/shoutcast/tools/sc_serv2_linux_x64-latest.tar.gz" \
 && echo "${SC2_SHA256}  /tmp/sc2.tar.gz" | sha256sum -c - \
 && mkdir -p /tmp/sc2 && tar -xzf /tmp/sc2.tar.gz -C /tmp/sc2 \
 && install -D -m 0755 /tmp/sc2/sc_serv /opt/shoutcast/sc_serv \
 && curl -fsSL -o /tmp/sc1.tar.gz \
      "https://mirror.lchost.net/download.nullsoft.com/shoutcast/tools/sc_serv_1.9.8_Linux.tar.gz" \
 && echo "${SC1_SHA256}  /tmp/sc1.tar.gz" | sha256sum -c - \
 && mkdir -p /tmp/sc1 && tar -xzf /tmp/sc1.tar.gz -C /tmp/sc1 \
 && install -D -m 0755 /tmp/sc1/sc_serv /opt/shoutcast1/sc_serv \
 && rm -rf /tmp/srs* /tmp/rsas* /tmp/sc1* /tmp/sc2*; fi \
 && apt-get purge -y --auto-remove curl unzip \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    ICECAST_BIN=/usr/bin/icecast2 \
    ICECAST_KH_BIN=/opt/icecast-kh/bin/icecast \
    LIQUIDSOAP_BIN=/usr/bin/liquidsoap \
    FFMPEG_BIN=/usr/bin/ffmpeg \
    MEDIAMTX_BIN=/usr/local/bin/mediamtx \
    RED5_FREE_HOME=/opt/red5
WORKDIR /app
COPY --from=icecast-kh /opt/icecast-kh /opt/icecast-kh
COPY --from=build --chown=node:node /app /app
COPY docker-entrypoint.sh /usr/local/bin/letsstreamit-entrypoint.sh
RUN chmod 0755 /usr/local/bin/letsstreamit-entrypoint.sh \
 && mkdir -p /var/lib/letsstreamit && chown node:node /var/lib/letsstreamit
# No USER line: the entrypoint starts as root to give a mounted
# /var/lib/letsstreamit volume to node, then runs Postgres and the panel as node.
EXPOSE 3000
VOLUME ["/var/lib/letsstreamit"]
ENTRYPOINT ["/usr/local/bin/letsstreamit-entrypoint.sh"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r => process.exit(r.status < 500 ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node_modules/.bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]
