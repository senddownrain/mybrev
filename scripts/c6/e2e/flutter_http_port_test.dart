// C5 reader (Flutter #191) over the C6 loopback Hosting port, VM only.
// Copy into <flutter checkout>/test/ and run from that checkout:
//   node <web>/scripts/c6/e2e/serve-chain.mjs flutter test test/flutter_http_port_test.dart
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive/hive.dart';
import 'package:http/http.dart' as http;
import 'package:mybrev_flutter/content/content_store.dart';
import 'package:mybrev_flutter/content/release_v1/errors.dart';
import 'package:mybrev_flutter/content/release_v1/object_cache.dart';
import 'package:mybrev_flutter/content/release_v1/release_v1_updater.dart';
import 'package:mybrev_flutter/content/release_v1/transport.dart';
import 'package:mybrev_flutter/services/hive_service.dart';

final _base = Platform.environment['C6_PORT_BASE']!;
final _control = Platform.environment['C6_PORT_CONTROL']!;

Future<String> _ask(String path) async {
  final response = await http.get(Uri.parse('$_control/$path'));
  expect(response.statusCode, 200);
  return response.body;
}

void main() {
  late Directory directory;
  final store = ContentStore.instance;

  setUp(() async {
    directory = await Directory.systemTemp.createTemp('c6-port-');
    await HiveService.init(path: directory.path);
    store.releaseV1Mode = true;
  });
  tearDown(() async {
    await store.idle();
    await Hive.close();
    await directory.delete(recursive: true);
  });

  ContentReleaseV1Updater updater() => ContentReleaseV1Updater(
    transport: HttpReleaseV1Transport(root: '${_base}content-release/v1/'),
    cache: MemoryReleaseV1ObjectCache(),
  );

  test('N → N+1 → N+2, then a pointer rollback is ignored', () async {
    final reader = updater();
    final downloaded = <int>[];
    for (final seq in [1, 2, 3]) {
      await _ask('deploy/$seq');
      final result = await reader.update();
      expect(result.status, ReleaseV1Status.installed);
      downloaded.add(result.downloaded);
      expect(store.activeGeneration!['releaseSeq'], seq);
    }
    expect(downloaded.last, 0);
    expect(downloaded[1], lessThan(downloaded[0]));
    await _ask('deploy/2');
    expect((await reader.update()).status, ReleaseV1Status.stale);
    expect(store.activeGeneration!['releaseSeq'], 3);
  });

  for (final fault in ['corrupt', 'missing']) {
    test('$fault object keeps the installed generation', () async {
      await _ask('deploy/1');
      final reader = updater();
      await reader.update();
      await _ask('deploy/2');
      await _ask('fault/$fault');
      await expectLater(reader.update(), throwsA(isA<ReleaseV1Error>()));
      expect(store.activeGeneration!['releaseSeq'], 1);
      await _ask('deploy/2');
      expect((await reader.update()).status, ReleaseV1Status.installed);
      expect(store.activeGeneration!['releaseSeq'], 2);
    });
  }

  test('only /content-release/v1/ is requested', () async {
    final log = (jsonDecode(await _ask('log')) as List).cast<String>();
    expect(log, isNotEmpty);
    expect(log.where((p) => !p.startsWith('content-release/v1/')), isEmpty);
  });
}
