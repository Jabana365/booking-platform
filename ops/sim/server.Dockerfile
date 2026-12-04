# What a rented Ubuntu server has when it is handed over, as far as a container can have it: systemd,
# SSH, cron and a firewall. Nothing of the application is in here; the deploy guide installs it.
FROM ubuntu:24.04
ENV container=docker

# This server shares the kernel of Docker's virtual machine, so nothing in it may load a module.
RUN dpkg-divert --local --rename --add /usr/sbin/modprobe && ln -s /bin/true /usr/sbin/modprobe

# policy-rc.d is the image's way of keeping packages from starting services; a server starts them.
# The masked units would reach through to that shared kernel, its devices or its clock.
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       systemd systemd-sysv dbus openssh-server ufw cron sudo adduser curl ca-certificates git nano openssl \
  && rm -rf /var/lib/apt/lists/* \
  && rm -f /usr/sbin/policy-rc.d \
  && systemctl mask \
       systemd-udevd.service systemd-udevd-control.socket systemd-udevd-kernel.socket \
       systemd-udev-trigger.service systemd-udev-settle.service systemd-modules-load.service \
       kmod-static-nodes.service systemd-sysctl.service systemd-binfmt.service \
       proc-sys-fs-binfmt_misc.automount proc-sys-fs-binfmt_misc.mount systemd-timesyncd.service \
       systemd-pstore.service systemd-firstboot.service fstrim.timer \
       getty.target console-getty.service getty-static.service \
       sys-kernel-config.mount sys-kernel-debug.mount sys-kernel-tracing.mount \
       sys-fs-fuse-connections.mount dev-hugepages.mount dev-mqueue.mount

STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
