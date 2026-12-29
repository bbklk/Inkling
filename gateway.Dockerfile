FROM nginx:alpine
COPY gateway.conf /etc/nginx/conf.d/default.conf
COPY demo/ /usr/share/nginx/html/
RUN chmod -R a+rX /usr/share/nginx/html && chmod 644 /etc/nginx/conf.d/default.conf
