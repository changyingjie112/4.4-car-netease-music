package com.ncmcs11;

import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/** Android 4.4 supports TLS 1.2 but does not enable it by default. */
final class Tls12SocketFactory extends SSLSocketFactory {
  private final SSLSocketFactory delegate;

  Tls12SocketFactory() throws Exception {
    SSLContext context = SSLContext.getInstance("TLSv1.2");
    context.init(null, null, null);
    delegate = context.getSocketFactory();
  }

  private Socket enable(Socket socket, String host) {
    if (socket instanceof SSLSocket) {
      SSLSocket ssl = (SSLSocket) socket;
      ssl.setEnabledProtocols(new String[] { "TLSv1.2" });
      if (host != null && !host.isEmpty()) {
        try {
          java.lang.reflect.Method m = ssl.getClass().getMethod("setHostname", String.class);
          m.invoke(ssl, host);
        } catch (Throwable ignored) {}
      }
    }
    return socket;
  }

  @Override public String[] getDefaultCipherSuites() { return delegate.getDefaultCipherSuites(); }
  @Override public String[] getSupportedCipherSuites() { return delegate.getSupportedCipherSuites(); }
  @Override public Socket createSocket(Socket s, String host, int port, boolean autoClose) throws IOException {
    return enable(delegate.createSocket(s, host, port, autoClose), host);
  }
  @Override public Socket createSocket(String host, int port) throws IOException {
    return enable(delegate.createSocket(host, port), host);
  }
  @Override public Socket createSocket(String host, int port, InetAddress localHost, int localPort) throws IOException {
    return enable(delegate.createSocket(host, port, localHost, localPort), host);
  }
  @Override public Socket createSocket(InetAddress host, int port) throws IOException {
    return enable(delegate.createSocket(host, port), host.getHostName());
  }
  @Override public Socket createSocket(InetAddress address, int port, InetAddress localAddress, int localPort) throws IOException {
    return enable(delegate.createSocket(address, port, localAddress, localPort), address.getHostName());
  }
}
