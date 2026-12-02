import cloudMailConfig from '../mail-vue/vite.config.js';

const labels = {
  zh: {
    cloudflareEmailSending: '服务器邮件发送',
    otherEmailDesc: '转发到外部邮箱使用服务器配置的发信通道。',
  },
  en: {
    cloudflareEmailSending: 'Server email sending',
    otherEmailDesc: 'Forwarding to an external address uses the server’s configured mail transport.',
  },
};

export default (options) => {
  const config = cloudMailConfig(options);
  config.plugins.push({
    name: 'linux-mail-transport-labels',
    transform(source, id) {
      const language = id.match(/\/src\/i18n\/(zh|en)\.js$/)?.[1];
      if (!language) return null;
      for (const [key, value] of Object.entries(labels[language])) {
        source = source.replace(new RegExp(`(\\b${key}: )'[^']*'`), (_, prefix) => prefix + JSON.stringify(value));
      }
      return source;
    },
  });
  return config;
};
