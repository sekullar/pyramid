package com.sekullar.pyramid

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AddressesTest {
    @Test fun readsHostsAndPort() {
        val r = JSONObject("""{"ok":true,"hosts":["192.168.1.45","10.0.0.9"],"port":47820}""")
        assertEquals(listOf("192.168.1.45", "10.0.0.9") to 47820, Addresses.fromReply(r))
    }

    @Test fun dropsBlanksAndDuplicates() {
        val r = JSONObject("""{"hosts":["10.0.0.9","","10.0.0.9"," "],"port":47820}""")
        assertEquals(listOf("10.0.0.9") to 47820, Addresses.fromReply(r))
    }

    @Test fun oldDesktopWithoutAddressesChangesNothing() {
        assertNull(Addresses.fromReply(JSONObject("""{"ok":true,"name":"PC"}""")))
    }

    @Test fun refusesEmptyListOrBadPort() {
        assertNull(Addresses.fromReply(JSONObject("""{"hosts":[],"port":47820}""")))
        assertNull(Addresses.fromReply(JSONObject("""{"hosts":["10.0.0.9"],"port":0}""")))
        assertNull(Addresses.fromReply(JSONObject("""{"hosts":["10.0.0.9"],"port":70000}""")))
    }
}
