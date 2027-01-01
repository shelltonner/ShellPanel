package io.shellpanel.monitor;

import java.io.BufferedInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;

final class LineReader {
    private final BufferedInputStream input;
    private final byte[] data = new byte[512 * 1024];

    LineReader(InputStream stream) {
        input = new BufferedInputStream(stream);
    }

    String next(int limit) throws IOException {
        int count = 0;
        while (true) {
            int b = input.read();
            if (b == -1) throw new EOFException();
            if (b == '\n') break;
            if (count == limit) throw new IOException("Oversized frame");
            data[count++] = (byte) b;
        }
        if (count > 0 && data[count - 1] == '\r') count--;
        return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(data, 0, count)).toString();
    }
}
