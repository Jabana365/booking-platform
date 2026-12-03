# Build context is the repository root. The same major version as the database, so that its dumps
# can be read back.
FROM postgres:16-alpine
RUN apk add --no-cache age rclone && mkdir /backups && chown postgres:postgres /backups
COPY --chmod=755 ops/backup-pg.sh ops/restore-check.sh /usr/local/bin/
# rclone is configured by the environment alone.
ENV RCLONE_CONFIG=/dev/null
USER postgres
ENTRYPOINT []
CMD ["backup-pg.sh"]
