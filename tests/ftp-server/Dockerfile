# Throwaway FTP server for the integration tests: pure-ftpd, the server most shared hosts run.
FROM alpine:3.22
RUN apk add --no-cache pure-ftpd \
 && adduser -D -h /home/deploy deploy \
 && echo "deploy:deploy-password" | chpasswd
EXPOSE 21 46100-46109
# -l unix  authenticate against system users      -E  no anonymous access
# -A       chroot every user in their home        -H  no reverse DNS lookups
# -Y 1     TLS offered but not required, so plain FTP can be tested too
# -P / -p  address and ports announced for passive data connections
CMD ["pure-ftpd", "-l", "unix", "-E", "-A", "-H", "-Y", "1", "-P", "127.0.0.1", "-p", "46100:46109"]
